import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  process.env.JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
  return {
    cookieGet: vi.fn(),
    prisma: { user: { findUnique: vi.fn(), update: vi.fn() } },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.cookieGet }),
}));
vi.mock("./prisma", () => ({ prisma: mocks.prisma }));

import { createToken } from "./auth";
import { getTokenVersion, requireAuth, revokeSessions } from "./auth-api";

const base = { userId: "u1", email: "a@b.com", name: "A" };

async function withCookie(tv?: number) {
  const token = await createToken(tv === undefined ? base : { ...base, tv });
  mocks.cookieGet.mockReturnValue({ value: token });
}
const missingColumn = () => Object.assign(new Error("column does not exist"), { code: "P2022" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("requireAuth", () => {
  it("returns 401 JSON when there is no cookie", async () => {
    mocks.cookieGet.mockReturnValue(undefined);
    const [session, res] = await requireAuth();
    expect(session).toBeNull();
    expect(res?.status).toBe(401);
    expect(await res?.json()).toEqual({ error: "Unauthorized" });
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("accepts a token whose tv equals the database tokenVersion", async () => {
    await withCookie(2);
    mocks.prisma.user.findUnique.mockResolvedValue({ tokenVersion: 2 });
    const [session, res] = await requireAuth();
    expect(res).toBeNull();
    expect(session?.userId).toBe("u1");
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "u1" },
      select: { tokenVersion: true },
    });
  });

  it("returns 401 when the token's tv is older than the database tokenVersion (revoked)", async () => {
    await withCookie(1);
    mocks.prisma.user.findUnique.mockResolvedValue({ tokenVersion: 2 });
    const [session, res] = await requireAuth();
    expect(session).toBeNull();
    expect(res?.status).toBe(401);
  });

  it("returns 401 when the token's tv is newer than the database tokenVersion", async () => {
    await withCookie(5);
    mocks.prisma.user.findUnique.mockResolvedValue({ tokenVersion: 2 });
    expect((await requireAuth())[1]?.status).toBe(401);
  });

  it("treats a token without tv (issued before this change) as version 0", async () => {
    await withCookie(undefined);
    mocks.prisma.user.findUnique.mockResolvedValue({ tokenVersion: 0 });
    expect((await requireAuth())[1]).toBeNull();
    mocks.prisma.user.findUnique.mockResolvedValue({ tokenVersion: 1 });
    expect((await requireAuth())[1]?.status).toBe(401);
  });

  it("returns 401 when the user no longer exists", async () => {
    await withCookie(0);
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    expect((await requireAuth())[1]?.status).toBe(401);
  });

  it("falls back to tokenVersion 0 when the column is missing (P2022)", async () => {
    await withCookie(0);
    mocks.prisma.user.findUnique
      .mockRejectedValueOnce(missingColumn())
      .mockResolvedValueOnce({ id: "u1" });
    const [session, res] = await requireAuth();
    expect(res).toBeNull();
    expect(session?.userId).toBe("u1");
    // A token that claims a non-zero version is still rejected in that mode.
    await withCookie(3);
    mocks.prisma.user.findUnique
      .mockRejectedValueOnce(missingColumn())
      .mockResolvedValueOnce({ id: "u1" });
    expect((await requireAuth())[1]?.status).toBe(401);
  });

  it("rejects a deleted user even when the tokenVersion column is missing", async () => {
    await withCookie(0);
    mocks.prisma.user.findUnique
      .mockRejectedValueOnce(missingColumn())
      .mockResolvedValueOnce(null);
    expect((await requireAuth())[1]?.status).toBe(401);
  });

  it("fails closed (throws) on other database errors", async () => {
    await withCookie(0);
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    await expect(requireAuth()).rejects.toThrow("db down");
  });
});

describe("getTokenVersion / revokeSessions", () => {
  it("returns null for an unknown user", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    expect(await getTokenVersion("nope")).toBeNull();
  });

  it("revokeSessions increments tokenVersion for exactly that user", async () => {
    mocks.prisma.user.update.mockResolvedValue({ id: "u1" });
    expect(await revokeSessions("u1")).toBe(true);
    expect(mocks.prisma.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { tokenVersion: { increment: 1 } },
      select: { id: true },
    });
  });

  it("revokeSessions tolerates a missing column but rethrows other errors", async () => {
    mocks.prisma.user.update.mockRejectedValue(missingColumn());
    expect(await revokeSessions("u1")).toBe(false);
    mocks.prisma.user.update.mockRejectedValue(new Error("db down"));
    await expect(revokeSessions("u1")).rejects.toThrow("db down");
  });
});
