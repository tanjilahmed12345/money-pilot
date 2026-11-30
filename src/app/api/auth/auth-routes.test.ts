import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  process.env.JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
  return {
    compare: vi.fn(),
    hash: vi.fn(),
    cookieGet: vi.fn(),
    prisma: {
      $queryRaw: vi.fn(),
      $executeRaw: vi.fn(),
      user: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  // Under every limit by default.
  mocks.prisma.$queryRaw.mockResolvedValue([{ count: 1, retryAfter: 900 }]);
  mocks.prisma.user.findFirst.mockResolvedValue(USER);
  mocks.prisma.user.findUnique.mockResolvedValue({ tokenVersion: 3 });
  mocks.compare.mockResolvedValue(true);
  mocks.hash.mockResolvedValue("new-hash");
  mocks.prisma.user.create.mockResolvedValue({ id: "u2", name: "Bob", email: "bob@example.com" });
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
    mocks.prisma.user.findFirst.mockResolvedValue(null);
    mocks.compare.mockResolvedValue(false);
    const unknown = await login(post("login", { email: "nobody@example.com", password: "pw" }));
    const unknownCall = mocks.compare.mock.calls[0];

    mocks.compare.mockClear();
    mocks.prisma.user.findFirst.mockResolvedValue(USER);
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

  it("normalises the email and matches case-insensitively", async () => {
    await login(post("login", { email: "  ALICE@Example.COM ", password: "pw" }));
    expect(mocks.prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: { equals: "alice@example.com", mode: "insensitive" } },
      })
    );
  });

  it("rejects an invalid email with 400 before any user lookup", async () => {
    const res = await login(post("login", { email: "nope", password: "pw" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.findFirst).not.toHaveBeenCalled();
    expect(mocks.compare).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After when the IP+email limit (5) is exceeded", async () => {
    mocks.prisma.$queryRaw
      .mockResolvedValueOnce([{ count: 1, retryAfter: 900 }]) // per-IP
      .mockResolvedValueOnce([{ count: 6, retryAfter: 421.4 }]); // per-IP+email
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("422");
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(mocks.prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("returns 429 when the per-IP limit (30) is exceeded, before reading the body", async () => {
    mocks.prisma.$queryRaw.mockResolvedValueOnce([{ count: 31, retryAfter: 60 }]);
    const res = await login(post("login", "not json"));
    expect(res.status).toBe(429);
    expect(mocks.prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("applies limits of 30 and 5 per 15 minutes", async () => {
    await login(post("login", { email: "alice@example.com", password: "pw" }));
    const windowSecs = 15 * 60;
    const calls = mocks.prisma.$queryRaw.mock.calls.map((c: unknown[]) => c.slice(1));
    expect(calls).toHaveLength(2);
    for (const values of calls) expect(values).toContain(windowSecs);
    // 429 triggers on count > limit: 30 passes, 31 fails; 5 passes, 6 fails.
    mocks.prisma.$queryRaw.mockReset();
    mocks.prisma.$queryRaw
      .mockResolvedValueOnce([{ count: 30, retryAfter: 1 }])
      .mockResolvedValueOnce([{ count: 5, retryAfter: 1 }]);
    expect((await login(post("login", { email: "alice@example.com", password: "pw" }))).status).toBe(200);
  });

  it("keys the limiter on the first x-forwarded-for entry, and different IPs get different keys", async () => {
    const keyFor = async (ip: string) => {
      mocks.prisma.$queryRaw.mockClear();
      await login(post("login", { email: "alice@example.com", password: "pw" }, { "x-forwarded-for": ip }));
      return mocks.prisma.$queryRaw.mock.calls[0][1];
    };
    expect(await keyFor("1.1.1.1, 2.2.2.2")).toBe(await keyFor("1.1.1.1, 3.3.3.3"));
    expect(await keyFor("1.1.1.1")).not.toBe(await keyFor("4.4.4.4"));
  });

  it("fails open when the RateLimit table is missing (P2021)", async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(Object.assign(new Error("missing table"), { code: "P2021" }));
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(200);
  });

  it("still logs in with tv 0 when User.tokenVersion does not exist yet", async () => {
    mocks.prisma.user.findUnique.mockRejectedValue(missingColumn());
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(200);
    expect((await verifyToken(cookieToken(res) as string))?.tv).toBe(0);
    // The login lookup selects explicit columns so it never touches tokenVersion.
    expect(mocks.prisma.user.findFirst.mock.calls[0][0].select).not.toHaveProperty("tokenVersion");
  });

  it("returns a generic 500 on an unexpected database error", async () => {
    mocks.prisma.user.findFirst.mockRejectedValue(new Error("password=hunter2 leaked"));
    const res = await login(post("login", { email: "alice@example.com", password: "pw" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("hunter2");
  });
});

describe("POST /api/auth/register", () => {
  const body = { name: "Bob", email: "Bob@Example.com", password: "long-enough-pw" };

  beforeEach(() => {
    // No existing account by default.
    mocks.prisma.user.findFirst.mockResolvedValue(null);
  });

  it("creates the user with a lowercased email, tv 0, and sets the cookie", async () => {
    const res = await register(post("register", { ...body, email: "  Bob@Example.COM " }));
    expect(res.status).toBe(201);
    expect(mocks.prisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { name: "Bob", email: "bob@example.com", password: "new-hash" },
      })
    );
    expect(mocks.prisma.user.create.mock.calls[0][0].select).not.toHaveProperty("tokenVersion");
    expect((await verifyToken(cookieToken(res) as string))?.tv).toBe(0);
  });

  it.each([
    ["7 characters", "x".repeat(7)],
    ["129 characters", "x".repeat(129)],
  ])("rejects a password of %s with 400", async (_label, password) => {
    const res = await register(post("register", { ...body, password }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.create).not.toHaveBeenCalled();
    expect(mocks.hash).not.toHaveBeenCalled();
  });

  it("accepts passwords of exactly 8 and 128 characters", async () => {
    expect((await register(post("register", { ...body, password: "x".repeat(8) }))).status).toBe(201);
    expect((await register(post("register", { ...body, password: "x".repeat(128) }))).status).toBe(201);
  });

  it("rejects an invalid email with 400", async () => {
    expect((await register(post("register", { ...body, email: "bad" }))).status).toBe(400);
  });

  it("keeps the 409 for an existing email (case-insensitive lookup)", async () => {
    mocks.prisma.user.findFirst.mockResolvedValue({ id: "u1" });
    const res = await register(post("register", body));
    expect(res.status).toBe(409);
    expect(mocks.prisma.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: { equals: "bob@example.com", mode: "insensitive" } } })
    );
    expect(mocks.prisma.user.create).not.toHaveBeenCalled();
  });

  it("maps a unique-constraint race (P2002) to 409", async () => {
    mocks.prisma.user.findFirst.mockResolvedValue(null);
    mocks.prisma.user.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    expect((await register(post("register", body))).status).toBe(409);
  });

  it("returns 429 with Retry-After above 5 per hour per IP, before reading the body", async () => {
    mocks.prisma.$queryRaw.mockResolvedValue([{ count: 6, retryAfter: 3000 }]);
    const res = await register(post("register", body));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3000");
    expect(mocks.prisma.user.create).not.toHaveBeenCalled();
    // one-hour window
    expect(mocks.prisma.$queryRaw.mock.calls[0]).toContain(3600);
  });

  it("fails open when the rate-limit database errors", async () => {
    mocks.prisma.$queryRaw.mockRejectedValue(new Error("db down"));
    mocks.prisma.user.findFirst.mockResolvedValue(null);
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
    mocks.prisma.user.findUnique.mockRejectedValue(missingColumn());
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
    for (const fn of Object.values(mocks.prisma.passwordResetToken)) expect(fn).not.toHaveBeenCalled();
  });
});
