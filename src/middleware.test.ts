import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";

const SECRET = "test-secret-test-secret-test-secret-0123456789";
vi.hoisted(() => {
  process.env.JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
});
vi.mock("next/headers", () => ({ cookies: vi.fn() }));

import { createToken } from "@/lib/auth";
import { middleware } from "./middleware";

const enc = (s: string) => new TextEncoder().encode(s);

function req(path: string, token?: string) {
  return new NextRequest(`http://localhost${path}`, {
    headers: token ? { cookie: `mp-auth-token=${token}` } : {},
  });
}
const passedThrough = (res: Response) => res.headers.get("x-middleware-next") === "1";
const validToken = () => createToken({ userId: "u1", email: "a@b.com", name: "A", tv: 0 });

describe("middleware: API paths", () => {
  it("returns 401 JSON (not a redirect) without a session", async () => {
    const res = await middleware(req("/api/transactions"));
    expect(res.status).toBe(401);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("does NOT let a dotted path bypass auth (/api/transactions/x.json)", async () => {
    const res = await middleware(req("/api/transactions/x.json"));
    expect(res.status).toBe(401);
    expect(passedThrough(res)).toBe(false);
  });

  it("does not exempt an allowlisted extension under /api either", async () => {
    expect((await middleware(req("/api/transactions/x.png"))).status).toBe(401);
  });

  it("returns 401 and clears the cookie for an invalid token", async () => {
    const res = await middleware(req("/api/data", "garbage"));
    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toMatch(/mp-auth-token=;/);
  });

  it("rejects a token signed with another secret or algorithm", async () => {
    const claims = { userId: "u1", email: "a@b.com", name: "A" };
    const otherSecret = await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("7d")
      .sign(enc("another-secret-another-secret-another-0000"));
    const otherAlg = await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS512" })
      .setExpirationTime("7d")
      .sign(enc(SECRET));
    expect((await middleware(req("/api/data", otherSecret))).status).toBe(401);
    expect((await middleware(req("/api/data", otherAlg))).status).toBe(401);
  });

  it("passes through with a valid session", async () => {
    expect(passedThrough(await middleware(req("/api/data", await validToken())))).toBe(true);
  });

  it("keeps /api/auth/* public", async () => {
    expect(passedThrough(await middleware(req("/api/auth/login")))).toBe(true);
    expect(passedThrough(await middleware(req("/api/auth/me")))).toBe(true);
  });
});

describe("middleware: page paths", () => {
  it("redirects to /auth without a session", async () => {
    const res = await middleware(req("/dashboard"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location") as string).pathname).toBe("/auth");
  });

  it("redirects dotted non-asset page paths too", async () => {
    const res = await middleware(req("/dashboard.json"));
    expect(res.status).toBe(307);
  });

  it("redirects and clears the cookie for an invalid token", async () => {
    const res = await middleware(req("/dashboard", "garbage"));
    expect(res.status).toBe(307);
    expect(res.headers.get("set-cookie")).toMatch(/mp-auth-token=;/);
  });

  it("keeps /auth public and lets a valid session through", async () => {
    expect(passedThrough(await middleware(req("/auth")))).toBe(true);
    expect(passedThrough(await middleware(req("/dashboard", await validToken())))).toBe(true);
  });
});

describe("middleware: static assets", () => {
  it.each(["/logo.svg", "/images/a.PNG", "/manifest.webmanifest", "/fonts/x.woff2", "/robots.txt", "/_next/static/a.js"])(
    "lets %s through without a session",
    async (path) => {
      expect(passedThrough(await middleware(req(path)))).toBe(true);
    }
  );
});
