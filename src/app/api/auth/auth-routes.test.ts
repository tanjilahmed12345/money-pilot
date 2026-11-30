import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  process.env.JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
  return {
    compare: vi.fn(),
    hash: vi.fn(),
    cookieGet: vi.fn(),
    // Rate-limit counter rows returned in order; falls back to "well under every limit".
    rlQueue: [] as Array<{ count: number; retryAfter: number }>,
    // Stored users, matched by exact lower("email") equality like the real SQL.
    users: [] as Array<{ id: string; name: string; email: string; password: string }>,
    insertUser: vi.fn(),
    prisma: {
      $queryRaw: vi.fn(),
      $executeRaw: vi.fn(),
      $transaction: vi.fn(),
      category: { createMany: vi.fn() },
      user: { findUnique: vi.fn(), update: vi.fn() },
      passwordResetToken: { findUnique: vi.fn(), create: vi.fn(), deleteMany: vi.fn(), delete: vi.fn() },
    },
  };
});

vi.mock("bcryptjs", () => ({ default: { compare: mocks.compare, hash: mocks.hash } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.cookieGet }),
}));

import { verifyToken, createToken } from "@/lib/auth";
import { POST as login } from "./login/route";
import { POST as register } from "./register/route";
import { POST as logout } from "./logout/route";
import { POST as forgotPassword } from "./forgot-password/route";
import { POST as resetPassword } from "./reset-password/route";

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/auth/${path}`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", "x-forwarded-for": "9.9.9.9", ...headers },
  });
}
const cookieToken = (res: Response) => /mp-auth-token=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
const missingColumn = () => Object.assign(new Error("no column"), { code: "P2022" });

const USER = { id: "u1", name: "Alice", email: "Alice@Example.com", password: "stored-hash" };

const sqlOf = (strings: TemplateStringsArray) => strings.join("?");
/** $queryRaw calls that were rate-limit upserts / user lookups / user inserts. */
const callsMatching = (re: RegExp) =>
  mocks.prisma.$queryRaw.mock.calls.filter((c: unknown[]) => re.test(sqlOf(c[0] as TemplateStringsArray)));
const rateLimitCalls = () => callsMatching(/INSERT INTO "RateLimit"/);
const lookupCalls = () => callsMatching(/FROM "User"/);
const insertCalls = () => callsMatching(/INSERT INTO "User"/);

beforeEach(() => {
  // rate-limit.ts runs a 1%-probability cleanup DELETE; pin it off so call counts are deterministic.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.rlQueue.length = 0;
  mocks.users.length = 0;
  mocks.users.push(USER);
  mocks.insertUser.mockResolvedValue([{ id: "u2", name: "Bob", email: "bob@example.com" }]);
  mocks.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = sqlOf(strings);
    if (sql.includes('INSERT INTO "RateLimit"')) return [mocks.rlQueue.shift() ?? { count: 1, retryAfter: 900 }];
    if (sql.includes('INSERT INTO "User"')) return mocks.insertUser(...values);
    if (sql.includes('FROM "User"')) {
      const row = mocks.users.find((u) => u.email.toLowerCase() === values[0]);
      return row ? [row] : [];
    }
    throw new Error(`unexpected query: ${sql}`);
  });
  mocks.prisma.user.findUnique.mockResolvedValue({ tokenVersion: 3 });
  // Register creates the user and seeds default categories in one interactive transaction.
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(mocks.prisma));
  mocks.prisma.category.createMany.mockResolvedValue({ count: 9 });
  mocks.compare.mockResolvedValue(true);
  mocks.hash.mockResolvedValue("new-hash");
});

describe("POST /api/auth/login", () => {
  it("logs in, sets an httpOnly cookie and puts the DB tokenVersion in the JWT", async () => {
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    const session = await verifyToken(cookieToken(res) as string);
    expect(session).toMatchObject({ userId: "u1", tv: 3 });
    expect(await res.json()).toEqual({ user: { id: "u1", name: "Alice", email: "Alice@Example.com" } });
  });

  it("returns the identical 401 for an unknown user and a wrong password, calling bcrypt in both paths", async () => {
    mocks.users.length = 0;
    mocks.compare.mockResolvedValue(false);
    const unknown = await login(post("login", { email: "nobody@example.com", password: "pw" }));
    const unknownCall = mocks.compare.mock.calls[0];

    mocks.compare.mockClear();
    mocks.users.push(USER);
    const wrong = await login(post("login", { email: "alice@example.com", password: "pw" }));
    const wrongCall = mocks.compare.mock.calls[0];

    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
    expect(unknown.headers.get("set-cookie")).toBeNull();

    // bcrypt ran for the unknown user too, against a cost-12 dummy hash.
    expect(unknownCall).toBeDefined();
    expect(unknownCall[1]).toMatch(/^\$2[aby]\$12\$/);
    expect(wrongCall[1]).toBe("stored-hash");
  });

  it("normalises the email and looks it up by exact lower(email), not ILIKE", async () => {
    await login(post("login", { email: "  ALICE@Example.COM ", password: "pw" }));
    const calls = lookupCalls();
    expect(calls).toHaveLength(1);
    const sql = sqlOf(calls[0][0]);
    expect(sql).toMatch(/lower\("email"\) = /);
    expect(sql).not.toMatch(/ILIKE|LIKE/i);
    expect(sql).toMatch(/SELECT "id", "name", "email", "password" FROM "User"/);
    expect(sql).not.toMatch(/tokenVersion/);
    expect(sql).toMatch(/ORDER BY "createdAt" ASC\s+LIMIT 1/);
    expect(calls[0].slice(1)).toEqual(["alice@example.com"]);
  });

  it("matches a stored mixed-case email (A_B@X.com finds a_b@x.com)", async () => {
    mocks.users.length = 0;
    mocks.users.push({ ...USER, email: "a_b@x.com" });
    const res = await login(post("login", { email: "A_B@X.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect((await res.json()).user.email).toBe("a_b@x.com");
  });

  it("does not treat _ as a wildcard: a_b@x.com does not log into the axb@x.com account", async () => {
    mocks.users.length = 0;
    mocks.users.push({ ...USER, id: "other", email: "axb@x.com" });
    const res = await login(post("login", { email: "a_b@x.com", password: "pw" }));
    expect(res.status).toBe(401);
  });

  it("resets the IP+email counter on a successful login, and only that one", async () => {
    await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(mocks.prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const [strings, key] = mocks.prisma.$executeRaw.mock.calls[0];
    expect(sqlOf(strings)).toMatch(/DELETE FROM "RateLimit" WHERE "key" = /);
    const pairKey = rateLimitCalls()[1][1]; // second limiter call is the IP+email pair
    expect(key).toBe(pairKey);
  });

  it("does not reset the counter after a failed login", async () => {
    mocks.compare.mockResolvedValue(false);
    await login(post("login", { email: "alice@example.com", password: "bad-pw" }));
    expect(mocks.prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it("still logs in when resetting the counter fails (fail open)", async () => {
    mocks.prisma.$executeRaw.mockRejectedValue(Object.assign(new Error("no table"), { code: "P2021" }));
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(200);
  });

  it("rejects an invalid email with 400 before any user lookup", async () => {
    const res = await login(post("login", { email: "nope", password: "pw" }));
    expect(res.status).toBe(400);
    expect(lookupCalls()).toHaveLength(0);
    expect(mocks.compare).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After when the IP+email limit (5) is exceeded", async () => {
    mocks.rlQueue.push({ count: 1, retryAfter: 900 }, { count: 6, retryAfter: 421.4 }); // per-IP, per-IP+email
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("422");
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(lookupCalls()).toHaveLength(0);
  });

  it("returns 429 when the per-IP limit (30) is exceeded, before reading the body", async () => {
    mocks.rlQueue.push({ count: 31, retryAfter: 60 });
    const res = await login(post("login", "not json"));
    expect(res.status).toBe(429);
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("applies limits of 30 and 5 per 15 minutes", async () => {
    await login(post("login", { email: "alice@example.com", password: "pw" }));
    const windowSecs = 15 * 60;
    const calls = rateLimitCalls().map((c: unknown[]) => c.slice(1));
    expect(calls).toHaveLength(2);
    for (const values of calls) expect(values).toContain(windowSecs);
    // 429 triggers on count > limit: 30 passes, 31 fails; 5 passes, 6 fails.
    mocks.rlQueue.push({ count: 30, retryAfter: 1 }, { count: 5, retryAfter: 1 });
    expect((await login(post("login", { email: "alice@example.com", password: "pw" }))).status).toBe(200);
  });

  it("keys the limiter on the first x-forwarded-for entry, and different IPs get different keys", async () => {
    const keyFor = async (ip: string) => {
      mocks.prisma.$queryRaw.mockClear();
      await login(post("login", { email: "alice@example.com", password: "pw" }, { "x-forwarded-for": ip }));
      return rateLimitCalls()[0][1];
    };
    expect(await keyFor("1.1.1.1, 2.2.2.2")).toBe(await keyFor("1.1.1.1, 3.3.3.3"));
    expect(await keyFor("1.1.1.1")).not.toBe(await keyFor("4.4.4.4"));
  });

  it("fails open when the RateLimit table is missing (P2021)", async () => {
    const base = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...v: unknown[]) => {
      if (sqlOf(strings).includes('"RateLimit"')) throw Object.assign(new Error("missing table"), { code: "P2021" });
      return base(strings, ...v);
    });
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(200);
  });

  it("still logs in with tv 0 when User.tokenVersion does not exist yet", async () => {
    mocks.prisma.user.findUnique.mockRejectedValueOnce(missingColumn()).mockResolvedValue({ id: "u1" });
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect((await verifyToken(cookieToken(res) as string))?.tv).toBe(0);
    // The login lookup selects explicit columns so it never touches tokenVersion.
    expect(sqlOf(lookupCalls()[0][0])).not.toMatch(/tokenVersion/);
  });

  it("returns a generic 500 on an unexpected database error", async () => {
    const base = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...v: unknown[]) => {
      if (sqlOf(strings).includes('FROM "User"')) throw new Error("password=hunter2 leaked");
      return base(strings, ...v);
    });
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("hunter2");
  });
});

describe("POST /api/auth/register", () => {
  const body = { name: "Bob", email: "Bob@Example.com", password: "long-enough-pw" };

  beforeEach(() => {
    // No existing account by default.
    mocks.users.length = 0;
  });

  it("creates the user with a raw insert (lowercased email, no tokenVersion column), tv 0, and sets the cookie", async () => {
    const res = await register(post("register", { ...body, email: "  Bob@Example.COM " }));
    expect(res.status).toBe(201);
    const calls = insertCalls();
    expect(calls).toHaveLength(1);
    const sql = sqlOf(calls[0][0]);
    expect(sql).toMatch(/INSERT INTO "User" \("id", "name", "email", "password", "createdAt", "updatedAt"\)/);
    expect(sql).toMatch(/RETURNING "id", "name", "email"/);
    expect(sql).not.toMatch(/tokenVersion/);
    const [id, name, email, password] = calls[0].slice(1);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect([name, email, password]).toEqual(["Bob", "bob@example.com", "new-hash"]);
    expect((await verifyToken(cookieToken(res) as string))?.tv).toBe(0);
    expect(await res.json()).toEqual({ user: { id: "u2", name: "Bob", email: "bob@example.com" } });
  });

  it("creates the user and seeds the default categories in one transaction (same client)", async () => {
    const res = await register(post("register", { ...body, email: "bob@example.com" }));
    expect(res.status).toBe(201);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.category.createMany).toHaveBeenCalledTimes(1);
    const arg = mocks.prisma.category.createMany.mock.calls[0][0];
    expect(arg.skipDuplicates).toBe(true);
    expect(arg.data).toHaveLength(9);
    expect(arg.data.every((d: { userId: string }) => d.userId === "u2")).toBe(true);
  });

  it("a seed failure aborts registration (500) without setting a cookie", async () => {
    mocks.prisma.category.createMany.mockRejectedValue(new Error("boom"));
    const res = await register(post("register", { ...body, email: "bob@example.com" }));
    expect(res.status).toBe(500);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it.each([
    ["7 characters", "x".repeat(7)],
    ["129 characters", "x".repeat(129)],
  ])("rejects a password of %s with 400", async (_label, password) => {
    const res = await register(post("register", { ...body, password }));
    expect(res.status).toBe(400);
    expect(insertCalls()).toHaveLength(0);
    expect(mocks.hash).not.toHaveBeenCalled();
  });

  it("accepts passwords of exactly 8 and 128 characters", async () => {
    expect((await register(post("register", { ...body, password: "x".repeat(8) }))).status).toBe(201);
    expect((await register(post("register", { ...body, password: "x".repeat(128) }))).status).toBe(201);
  });

  it("rejects an invalid email with 400", async () => {
    expect((await register(post("register", { ...body, email: "bad" }))).status).toBe(400);
  });

  it("keeps the 409 for an existing email (exact lower(email) lookup)", async () => {
    mocks.users.push({ id: "u1", name: "Bob", email: "bob@example.com", password: "h" });
    const res = await register(post("register", body));
    expect(res.status).toBe(409);
    const sql = sqlOf(lookupCalls()[0][0]);
    expect(sql).toMatch(/lower\("email"\) = /);
    expect(sql).not.toMatch(/LIKE/i);
    expect(insertCalls()).toHaveLength(0);
  });

  it("409s when A_B@X.com is registered over a stored a_b@x.com", async () => {
    mocks.users.push({ id: "u1", name: "A", email: "a_b@x.com", password: "h" });
    expect((await register(post("register", { ...body, email: "A_B@X.com" }))).status).toBe(409);
  });

  it("does not treat _ as a wildcard: a_b@x.com registers fine next to axb@x.com", async () => {
    mocks.users.push({ id: "u1", name: "A", email: "axb@x.com", password: "h" });
    expect((await register(post("register", { ...body, email: "a_b@x.com" }))).status).toBe(201);
  });

  it.each([
    ["P2002", { code: "P2002" }],
    ["P2010 with Postgres 23505", { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "23505" } } } }],
    ["P2010 with adapter-pg UniqueConstraintViolation", { code: "P2010", meta: { driverAdapterError: { name: "DriverAdapterError", cause: { kind: "UniqueConstraintViolation", constraint: { fields: ["email"] } } } } }],
  ])("maps a unique-constraint race (%s) to 409", async (_label, extra) => {
    mocks.insertUser.mockRejectedValue(Object.assign(new Error("dup"), extra));
    expect((await register(post("register", body))).status).toBe(409);
  });

  it("returns a generic 500 for other raw-query failures (P2010 without 23505, P2022)", async () => {
    mocks.insertUser.mockRejectedValue(Object.assign(new Error("boom"), { code: "P2010", meta: { x: "42P01" } }));
    expect((await register(post("register", body))).status).toBe(500);
    mocks.insertUser.mockRejectedValue(Object.assign(new Error("boom"), { code: "P2022" }));
    expect((await register(post("register", body))).status).toBe(500);
  });

  it("returns 429 with Retry-After above 5 per hour per IP, before reading the body", async () => {
    mocks.rlQueue.push({ count: 6, retryAfter: 3000 });
    const res = await register(post("register", body));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3000");
    expect(insertCalls()).toHaveLength(0);
    // one-hour window
    expect(rateLimitCalls()[0]).toContain(3600);
  });

  it("fails open when the rate-limit database errors", async () => {
    const base = mocks.prisma.$queryRaw.getMockImplementation()!;
    mocks.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...v: unknown[]) => {
      if (sqlOf(strings).includes('"RateLimit"')) throw new Error("db down");
      return base(strings, ...v);
    });
    expect((await register(post("register", body))).status).toBe(201);
  });
});

describe("POST /api/auth/logout", () => {
  it("bumps tokenVersion for the session's user and clears the cookie", async () => {
    mocks.cookieGet.mockReturnValue({ value: await createToken({ userId: "u1", email: "a@b.com", name: "A", tv: 3 }) });
    mocks.prisma.user.update.mockResolvedValue({ id: "u1" });
    const res = await logout();
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "u1" }, data: { tokenVersion: { increment: 1 } } })
    );
    expect(res.headers.get("set-cookie")).toMatch(/mp-auth-token=;.*Max-Age=0/i);
  });

  it("does not bump anything for a stale (already revoked) token but still clears the cookie", async () => {
    mocks.cookieGet.mockReturnValue({ value: await createToken({ userId: "u1", email: "a@b.com", name: "A", tv: 1 }) });
    const res = await logout();
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
  });

  it("clears the cookie with no session at all", async () => {
    mocks.cookieGet.mockReturnValue(undefined);
    const res = await logout();
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
  });

  it("still logs out when the tokenVersion column is missing", async () => {
    mocks.cookieGet.mockReturnValue({ value: await createToken({ userId: "u1", email: "a@b.com", name: "A", tv: 0 }) });
    mocks.prisma.user.findUnique.mockRejectedValueOnce(missingColumn()).mockResolvedValue({ id: "u1" });
    mocks.prisma.user.update.mockRejectedValue(missingColumn());
    const res = await logout();
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
  });

  it("clears the cookie but reports 500 if revocation fails on a real DB error", async () => {
    mocks.cookieGet.mockReturnValue({ value: await createToken({ userId: "u1", email: "a@b.com", name: "A", tv: 3 }) });
    mocks.prisma.user.update.mockRejectedValue(new Error("db down"));
    const res = await logout();
    expect(res.status).toBe(500);
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=0/i);
  });
});

describe("password reset is disabled (T13)", () => {
  it.each([
    ["forgot-password", forgotPassword],
    ["reset-password", resetPassword],
  ])("%s returns 410 with a generic message and touches nothing", async (_name, handler) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await (handler as () => Promise<Response>)();
    expect(res.status).toBe(410);
    const json = await res.json();
    expect(json).toEqual({ error: "Password reset is not available." });
    expect(json).not.toHaveProperty("resetToken");
    expect(log).not.toHaveBeenCalled();
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.user.update).not.toHaveBeenCalled();
    expect(mocks.prisma.$queryRaw).not.toHaveBeenCalled();
    for (const fn of Object.values(mocks.prisma.passwordResetToken)) expect(fn).not.toHaveBeenCalled();
  });
});
