import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import manifest, { MANIFEST_BACKGROUND_COLOR, MANIFEST_THEME_COLOR } from "./manifest";

const root = join(__dirname, "..", "..");

function pngSize(file: string): { width: number; height: number } {
  const buf = readFileSync(file);
  expect(buf.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("web app manifest", () => {
  const m = manifest();

  it("has the installable-app basics", () => {
    expect(m.name).toBe("MoneyPilot");
    expect(m.short_name).toBe("MoneyPilot");
    expect(m.start_url).toBe("/dashboard");
    expect(m.display).toBe("standalone");
    expect(m.scope).toBe("/");
  });

  it("uses valid hex colours that match the design tokens in globals.css", () => {
    const css = readFileSync(join(__dirname, "globals.css"), "utf8");
    const darkStart = css.indexOf("\n.dark {");
    expect(darkStart).toBeGreaterThan(0);
    const light = css.slice(0, darkStart);
    const dark = css.slice(darkStart, css.indexOf("}", darkStart));
    expect(MANIFEST_THEME_COLOR).toMatch(/^#[0-9a-f]{6}$/i);
    expect(MANIFEST_BACKGROUND_COLOR).toMatch(/^#[0-9a-f]{6}$/i);
    expect(light).toContain(`--primary: ${MANIFEST_THEME_COLOR};`);
    expect(light).toContain(`--background: ${MANIFEST_BACKGROUND_COLOR};`);
    // layout.tsx viewport.themeColor uses the --background token of each theme.
    const layout = readFileSync(join(__dirname, "layout.tsx"), "utf8");
    expect(layout).toContain(`color: "${MANIFEST_BACKGROUND_COLOR}"`);
    expect(dark).toContain("--background: #0a0a0a;");
    expect(layout).toContain('color: "#0a0a0a"');
    expect(m.theme_color).toBe(MANIFEST_THEME_COLOR);
    expect(m.background_color).toBe(MANIFEST_BACKGROUND_COLOR);
  });

  it("declares 192, 512 and maskable 512 PNG icons that exist with the declared size", () => {
    const icons = m.icons ?? [];
    const find = (size: string, purpose: string) => icons.find((i) => i.sizes === size && i.purpose === purpose);
    for (const icon of [find("192x192", "any"), find("512x512", "any"), find("512x512", "maskable")]) {
      expect(icon).toBeDefined();
      expect(icon!.type).toBe("image/png");
      const file = join(root, "public", icon!.src);
      expect(existsSync(file), icon!.src).toBe(true);
      expect(statSync(file).size).toBeGreaterThan(0);
      const [w, h] = icon!.sizes!.split("x").map(Number);
      expect(pngSize(file)).toEqual({ width: w, height: h });
    }
  });

  it("ships the apple-touch-icon referenced by the layout", () => {
    const layout = readFileSync(join(__dirname, "layout.tsx"), "utf8");
    expect(layout).toContain("/icons/apple-touch-icon.png");
    expect(pngSize(join(root, "public/icons/apple-touch-icon.png"))).toEqual({ width: 180, height: 180 });
  });

  it("is allowed by the CSP: manifest-src falls back to default-src 'self'", async () => {
    const rules = await nextConfig.headers!();
    const csp = rules[0].headers.find((h) => h.key === "Content-Security-Policy")!.value;
    const directives = csp.split("; ");
    const manifestSrc = directives.find((d) => d.startsWith("manifest-src "));
    const effective = manifestSrc ?? directives.find((d) => d.startsWith("default-src "));
    expect(effective?.split(" ").slice(1)).toEqual(["'self'"]);
  });
});
