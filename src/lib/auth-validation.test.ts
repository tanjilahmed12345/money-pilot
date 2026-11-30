import { describe, expect, it } from "vitest";
import {
  emailSchema,
  loginSchema,
  newPasswordSchema,
  registerSchema,
  resetPasswordSchema,
} from "./validation";

describe("emailSchema", () => {
  it("trims and lowercases", () => {
    expect(emailSchema.parse("  Alice@Example.COM ")).toBe("alice@example.com");
  });

  it.each(["", "   ", "not-an-email", "a@", "@b.com", "a b@c.com"])("rejects %j", (value) => {
    expect(emailSchema.safeParse(value).success).toBe(false);
  });

  it("allows 254 characters and rejects 255", () => {
    const local = "a".repeat(64);
    const domain = (n: number) => `${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(n)}`;
    // 64 + 1 + 63 + 1 + 63 + 1 + n
    const ok = `${local}@${domain(254 - 64 - 1 - 63 - 1 - 63 - 1)}.com`.slice(0, 254);
    expect(ok.length).toBe(254);
    expect(emailSchema.safeParse(ok).success).toBe(true);
    expect(emailSchema.safeParse(`${"a".repeat(255)}@x.com`).success).toBe(false);
  });
});

describe("newPasswordSchema (register and reset)", () => {
  it("accepts 8 and 128 characters", () => {
    expect(newPasswordSchema.safeParse("x".repeat(8)).success).toBe(true);
    expect(newPasswordSchema.safeParse("x".repeat(128)).success).toBe(true);
  });

  it("rejects 7 and 129 characters", () => {
    expect(newPasswordSchema.safeParse("x".repeat(7)).success).toBe(false);
    expect(newPasswordSchema.safeParse("x".repeat(129)).success).toBe(false);
  });

  it("does not trim (spaces count)", () => {
    expect(newPasswordSchema.safeParse("       a").success).toBe(true);
  });

  it("is applied by registerSchema and resetPasswordSchema", () => {
    const user = { name: "A", email: "a@b.com" };
    expect(registerSchema.safeParse({ ...user, password: "short" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...user, password: "long-enough" }).success).toBe(true);
    expect(resetPasswordSchema.safeParse({ token: "t", password: "short" }).success).toBe(false);
    expect(resetPasswordSchema.safeParse({ token: "t", password: "x".repeat(129) }).success).toBe(false);
    expect(resetPasswordSchema.safeParse({ token: "t", password: "long-enough" }).success).toBe(true);
  });
});

describe("loginSchema / registerSchema", () => {
  it("normalises the email on both", () => {
    expect(loginSchema.parse({ email: " A@B.com ", password: "x" }).email).toBe("a@b.com");
    expect(registerSchema.parse({ name: "A", email: " A@B.com ", password: "12345678" }).email).toBe("a@b.com");
  });

  it("does not enforce the new minimum length on login (legacy 6-char passwords still work)", () => {
    expect(loginSchema.safeParse({ email: "a@b.com", password: "abc123" }).success).toBe(true);
    expect(loginSchema.safeParse({ email: "a@b.com", password: "" }).success).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(loginSchema.safeParse({ email: "a@b.com", password: "x", isAdmin: true }).success).toBe(false);
    expect(
      registerSchema.safeParse({ name: "A", email: "a@b.com", password: "12345678", tokenVersion: 9 }).success
    ).toBe(false);
  });
});
