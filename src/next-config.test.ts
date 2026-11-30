import { afterEach, describe, expect, it, vi } from "vitest";
import nextConfig, { buildCsp } from "../next.config";

async function headerMap(): Promise<Record<string, string>> {
  const rules = await nextConfig.headers!();
  const all = rules.filter((r) => r.source === "/:path*");
  expect(all).toHaveLength(1);
  return Object.fromEntries(all[0].headers.map((h) => [h.key, h.value]));
}

afterEach(() => vi.unstubAllEnvs());

describe("next.config security headers", () => {
  it("applies the fixed security headers to every route", async () => {
    const h = await headerMap();
    expect(h["Strict-Transport-Security"]).toBe("max-age=63072000; includeSubDomains");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Permissions-Policy"]).toBe("camera=(), microphone=(), geolocation=()");
    expect(h["Content-Security-Policy"]).toBeTruthy();
  });

  it("production CSP has the required directives and no unsafe-eval", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const csp = (await headerMap())["Content-Security-Policy"];
    expect(csp.split("; ")).toEqual([
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ]);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toMatch(/https?:/);
  });

  it("adds unsafe-eval to script-src only outside production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    expect((await headerMap())["Content-Security-Policy"]).toContain(
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    );
    expect(buildCsp(true)).not.toContain("unsafe-eval");
    expect(buildCsp(false)).toContain("'unsafe-eval'");
  });
});
