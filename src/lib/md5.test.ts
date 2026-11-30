import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { md5, md5Utf8, toHex } from "./md5";

const ref = (b: Uint8Array | string) => createHash("md5").update(b).digest("hex");

describe("md5", () => {
  it("matches the RFC 1321 test vectors", () => {
    const vectors: Array<[string, string]> = [
      ["", "d41d8cd98f00b204e9800998ecf8427e"],
      ["a", "0cc175b9c0f1b6a831c399e269772661"],
      ["abc", "900150983cd24fb0d6963f7d28e17f72"],
      ["message digest", "f96b697d7cb7938d525a2f31aaf161d0"],
      ["abcdefghijklmnopqrstuvwxyz", "c3fcd3d76192e4007dfb496cca67e13b"],
      [
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
        "d174ab98d277d9f5a5611c2c9f419d9f",
      ],
      [
        "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
        "57edf4a22be3c955ac49da2e2107b67a",
      ],
    ];
    for (const [input, expected] of vectors) expect(toHex(md5Utf8(input))).toBe(expected);
  });

  it("matches node:crypto around every padding boundary (0..200 bytes)", () => {
    for (let n = 0; n <= 200; n++) {
      const data = randomBytes(n);
      expect(toHex(md5(data)), `length ${n}`).toBe(ref(data));
    }
  });

  it("matches node:crypto for large input and multi-byte UTF-8", () => {
    const big = randomBytes(100_000);
    expect(toHex(md5(big))).toBe(ref(big));
    const s = "moneypilot:default-account:v1:৳ ñ 🤝 " + "x".repeat(500);
    expect(toHex(md5Utf8(s))).toBe(ref(s));
  });

  it("returns 16 bytes and lowercase hex", () => {
    const d = md5Utf8("abc");
    expect(d).toHaveLength(16);
    expect(toHex(d)).toMatch(/^[0-9a-f]{32}$/);
  });
});
