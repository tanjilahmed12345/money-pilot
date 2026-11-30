import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT, UnsecuredJWT } from "jose";

const SECRET = "test-secret-test-secret-test-secret-0123456789";
const enc = (s: string) => new TextEncoder().encode(s);

vi.mock("next/headers", () => ({ cookies: vi.fn() }));

async function loadAuth(secret: string | undefined) {
  vi.resetModules();
  if (secret === undefined) vi.stubEnv("JWT_SECRET", "");
  else vi.stubEnv("JWT_SECRET", secret);
  return import("./auth");
}

const payload = { userId: "u1", email: "a@b.com", name: "A" };

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("JWT secret handling", () => {
  it("throws when JWT_SECRET is missing", async () => {
    await expect(loadAuth(undefined)).rejects.toThrow(/JWT_SECRET/);
  });

  it("does not throw for a short secret; warns once without revealing the secret or its length", async () => {
    const short = "short-secret-xyz";
    const auth = await loadAuth(short);
    expect(console.warn).toHaveBeenCalledTimes(1);
    const msg = String((console.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0]);
    expect(msg).not.toContain(short);
    expect(msg).not.toContain(String(short.length));
    // Still usable.
    const token = await auth.createToken(payload);
    expect((await auth.verifyToken(token))?.userId).toBe("u1");
  });

  it("does not warn for a 32+ character secret", async () => {
    await loadAuth(SECRET);
    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe("verifyToken", () => {
  it("accepts a token it created and carries tv", async () => {
    const auth = await loadAuth(SECRET);
    const token = await auth.createToken({ ...payload, tv: 4 });
    expect(await auth.verifyToken(token)).toMatchObject({ userId: "u1", tv: 4 });
  });

  it("rejects a token signed with a different secret", async () => {
    const auth = await loadAuth(SECRET);
    const forged = await new SignJWT(payload)
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("7d")
      .sign(enc("another-secret-another-secret-another-0000"));
    expect(await auth.verifyToken(forged)).toBeNull();
  });

  it.each(["HS384", "HS512"])("rejects a token signed with %s even with the right secret (alg pinned)", async (alg) => {
    const auth = await loadAuth(SECRET);
    const token = await new SignJWT(payload)
      .setProtectedHeader({ alg })
      .setExpirationTime("7d")
      .sign(enc(SECRET));
    expect(await auth.verifyToken(token)).toBeNull();
  });

  it("rejects an unsecured (alg none) token", async () => {
    const auth = await loadAuth(SECRET);
    const token = new UnsecuredJWT(payload).setExpirationTime("7d").encode();
    expect(await auth.verifyToken(token)).toBeNull();
  });

  it("rejects a validly signed token that has no exp claim", async () => {
    const auth = await loadAuth(SECRET);
    const noExp = await new SignJWT(payload)
      .setProtectedHeader({ alg: "HS256" })
      .sign(enc(SECRET));
    expect(await auth.verifyToken(noExp)).toBeNull();
  });

  it("rejects an expired token, garbage, and a token without userId", async () => {
    const auth = await loadAuth(SECRET);
    const expired = await new SignJWT(payload)
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(enc(SECRET));
    const noUser = await new SignJWT({ email: "a@b.com" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("7d")
      .sign(enc(SECRET));
    expect(await auth.verifyToken(expired)).toBeNull();
    expect(await auth.verifyToken("not.a.jwt")).toBeNull();
    expect(await auth.verifyToken(noUser)).toBeNull();
  });
});
