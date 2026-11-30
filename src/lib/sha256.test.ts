import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256, sha256Utf8 } from "./sha256";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const ref = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

describe("sha256", () => {
  it("matches the FIPS test vectors", () => {
    expect(hex(sha256Utf8(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(hex(sha256Utf8("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hex(sha256Utf8("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
    );
  });

  it("matches node:crypto around every padding boundary (0..200 bytes)", () => {
    for (let n = 0; n <= 200; n++) {
      const data = randomBytes(n);
      expect(hex(sha256(data)), `length ${n}`).toBe(ref(data));
    }
  });

  it("matches node:crypto for large input and multi-byte UTF-8", () => {
    const big = randomBytes(100_000);
    expect(hex(sha256(big))).toBe(ref(big));
    const s = "lend-borrow-pair:৳ ñ 🤝 " + "x".repeat(500);
    expect(hex(sha256Utf8(s))).toBe(ref(s));
  });
});
