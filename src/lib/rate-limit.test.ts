import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: { $queryRaw: vi.fn(), $executeRaw: vi.fn() },
}));
vi.mock("./prisma", () => ({ prisma: mocks.prisma }));

import {
  getClientIp,
  rateLimit,
  rateLimitKey,
  refundRateLimit,
  resetRateLimit,
  tooManyRequests,
} from "./rate-limit";

const WINDOW = 15 * 60 * 1000;

beforeEach(() => {
  vi.clearAllMocks();
  // Never trigger the 1% housekeeping unless a test asks for it.
  vi.spyOn(Math, "random").mockReturnValue(0.99);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("rateLimit", () => {
  it("allows requests up to and including the limit", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([{ count: 5, retryAfter: 600 }]);
    expect(await rateLimit("k", 5, WINDOW)).toEqual({ ok: true, retryAfter: 0 });
  });

  it("blocks above the limit and reports retryAfter in whole seconds (rounded up)", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([{ count: 6, retryAfter: 599.2 }]);
    expect(await rateLimit("k", 5, WINDOW)).toEqual({ ok: false, retryAfter: 600 });
  });

  it("never reports a retryAfter below 1 second when blocked", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([{ count: 99, retryAfter: 0 }]);
    expect((await rateLimit("k", 5, WINDOW)).retryAfter).toBe(1);
  });

  it("uses a single atomic upsert with the key and the window in seconds as parameters", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([{ count: 1, retryAfter: 900 }]);
    await rateLimit("the-key", 5, WINDOW);
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = mocks.prisma.$queryRaw.mock.calls[0] as [string[], ...unknown[]];
    const sql = strings.join("?");
    expect(sql).toContain('INSERT INTO "RateLimit"');
    expect(sql).toContain('ON CONFLICT ("key") DO UPDATE');
    expect(sql).toContain("RETURNING");
    // Values are bound parameters, never interpolated into the SQL text.
    expect(sql).not.toContain("the-key");
    expect(values).toContain("the-key");
    expect(values).toContain(900);
  });

  it("fails open and logs when the RateLimit table is missing (P2021)", async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(Object.assign(new Error("table does not exist"), { code: "P2021" }));
    expect(await rateLimit("k", 1, WINDOW)).toEqual({ ok: true, retryAfter: 0 });
    expect(console.error).toHaveBeenCalledWith(
      "[rate-limit] failing open",
      expect.objectContaining({ code: "P2021" })
    );
  });

  it("fails open on any other database error without logging the error message", async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(new Error("connection refused for user=secret"));
    expect(await rateLimit("k", 1, WINDOW)).toEqual({ ok: true, retryAfter: 0 });
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).not.toContain("secret");
  });

  it("fails open when the upsert returns no row", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([]);
    expect((await rateLimit("k", 1, WINDOW)).ok).toBe(true);
  });

  it("prunes old rows occasionally and ignores a failing prune", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    mocks.prisma.$queryRaw.mockResolvedValue([{ count: 6, retryAfter: 10 }]);
    mocks.prisma.$executeRaw.mockRejectedValue(new Error("boom"));
    const res = await rateLimit("k", 5, WINDOW);
    expect(mocks.prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(false);
  });
});

describe("rateLimit with failClosed", () => {
  const closed = { failClosed: true };

  it("still allows and blocks by count when the database works", async () => {
    mocks.prisma.$queryRaw.mockResolvedValueOnce([{ count: 5, retryAfter: 600 }]);
    expect(await rateLimit("k", 5, WINDOW, closed)).toEqual({ ok: true, retryAfter: 0 });
    mocks.prisma.$queryRaw.mockResolvedValueOnce([{ count: 6, retryAfter: 600 }]);
    expect(await rateLimit("k", 5, WINDOW, closed)).toEqual({ ok: false, retryAfter: 600 });
  });

  it("refuses with unavailable (not a 429 wait) on a database error, logging name and code only", async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(
      Object.assign(new Error("connection refused for user=secret"), { code: "ECONNREFUSED" })
    );
    expect(await rateLimit("k", 5, WINDOW, closed)).toEqual({ ok: false, retryAfter: 0, unavailable: true });
    expect(console.error).toHaveBeenCalledWith(
      "[rate-limit] failing closed",
      expect.objectContaining({ code: "ECONNREFUSED" })
    );
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("secret");
  });

  it("refuses when the upsert returns no row", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([]);
    expect(await rateLimit("k", 5, WINDOW, closed)).toMatchObject({ ok: false, unavailable: true });
  });

  it.each([
    ["Prisma P2021", Object.assign(new Error("The table does not exist"), { code: "P2021" })],
    ["Postgres 42P01 in meta", Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { code: "42P01" } })],
    ["a relation-does-not-exist message", new Error('relation "RateLimit" does not exist')],
    ["a nested cause", Object.assign(new Error("driver"), { cause: { code: "42P01" } })],
  ])("stays fail-open and logs when the RateLimit table is missing (%s)", async (_label, err) => {
    mocks.prisma.$queryRaw.mockRejectedValue(err);
    expect(await rateLimit("k", 5, WINDOW, closed)).toEqual({ ok: true, retryAfter: 0 });
    expect(console.error).toHaveBeenCalledWith("[rate-limit] failing open", expect.anything());
  });

  it("treats a missing COLUMN (message mentions the relation) as a real error, not a missing table", async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(
      new Error('Raw query failed. Code: `42703`. Message: `column "count" of relation "RateLimit" does not exist`')
    );
    expect(await rateLimit("k", 5, WINDOW, closed)).toEqual({ ok: false, retryAfter: 0, unavailable: true });
  });

  it("without the option a database error is still fail-open", async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(new Error("boom"));
    expect(await rateLimit("k", 5, WINDOW)).toEqual({ ok: true, retryAfter: 0 });
    expect(await rateLimit("k", 5, WINDOW, { failClosed: false })).toEqual({ ok: true, retryAfter: 0 });
  });
});

describe("refundRateLimit", () => {
  it("is one tagged UPDATE that floors at 0 and only touches a live window", async () => {
    mocks.prisma.$executeRaw.mockResolvedValue(1);
    await refundRateLimit("abc");
    expect(mocks.prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.$queryRaw).not.toHaveBeenCalled();
    const [strings, key] = mocks.prisma.$executeRaw.mock.calls[0];
    const sql = strings.join("?");
    expect(sql).toContain('UPDATE "RateLimit"');
    expect(sql).toContain('GREATEST("count" - 1, 0)');
    expect(sql).toMatch(/WHERE "key" = \? AND "resetAt" >/);
    expect(sql).not.toContain("abc");
    expect(key).toBe("abc");
  });

  it("fails open: logs name and code and swallows any error", async () => {
    mocks.prisma.$executeRaw.mockRejectedValue(Object.assign(new Error("secret=1"), { code: "P2021" }));
    await expect(refundRateLimit("abc")).resolves.toBeUndefined();
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("P2021");
    expect(logged).not.toContain("secret=1");
  });
});

describe("getClientIp", () => {
  const req = (h: Record<string, string>) => new Request("http://x", { headers: h });

  it("takes the first x-forwarded-for entry", () => {
    expect(getClientIp(req({ "x-forwarded-for": " 1.2.3.4 , 10.0.0.1" }))).toBe("1.2.3.4");
  });
  it("prefers x-vercel-forwarded-for, then x-real-ip, then x-forwarded-for", () => {
    const all = {
      "x-vercel-forwarded-for": "7.7.7.7, 8.8.8.8",
      "x-real-ip": "5.6.7.8",
      "x-forwarded-for": "1.2.3.4",
    };
    expect(getClientIp(req(all))).toBe("7.7.7.7");
    expect(getClientIp(req({ "x-real-ip": "5.6.7.8", "x-forwarded-for": "1.2.3.4" }))).toBe("5.6.7.8");
  });
  it("falls back to 'unknown'", () => {
    expect(getClientIp(req({}))).toBe("unknown");
  });
});

describe("resetRateLimit", () => {
  it("deletes the counter row by key with a tagged query", async () => {
    mocks.prisma.$executeRaw.mockResolvedValue(1);
    await resetRateLimit("abc");
    const [strings, key] = mocks.prisma.$executeRaw.mock.calls[0];
    expect(strings.join("?")).toMatch(/DELETE FROM "RateLimit" WHERE "key" = \?/);
    expect(key).toBe("abc");
  });
  it("fails open: logs and swallows a DB error", async () => {
    mocks.prisma.$executeRaw.mockRejectedValue(Object.assign(new Error("secret=1"), { code: "P2021" }));
    await expect(resetRateLimit("abc")).resolves.toBeUndefined();
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).toContain("P2021");
    expect(logged).not.toContain("secret=1");
  });
});

describe("rateLimitKey / tooManyRequests", () => {
  it("hashes identifiers so no IP or email is stored", () => {
    const key = rateLimitKey("login:ip-email", "1.2.3.4", "a@b.com");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("a@b.com");
    expect(rateLimitKey("a", "b")).not.toBe(rateLimitKey("ab"));
  });

  it("returns 429 with a Retry-After header", async () => {
    const res = tooManyRequests(125);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("125");
    expect((await res.json()).error).toMatch(/3 minutes/);
  });
});
