import { describe, expect, it } from "vitest";
import { confirmTextMatches } from "./confirm-utils";

describe("confirmTextMatches", () => {
  it("needs the exact word, case-sensitive", () => {
    expect(confirmTextMatches("RESET", "RESET")).toBe(true);
    expect(confirmTextMatches("reset", "RESET")).toBe(false);
    expect(confirmTextMatches("RESE", "RESET")).toBe(false);
    expect(confirmTextMatches("", "RESET")).toBe(false);
  });

  it("forgives surrounding whitespace only", () => {
    expect(confirmTextMatches("  RESET ", "RESET")).toBe(true);
    expect(confirmTextMatches("RE SET", "RESET")).toBe(false);
  });

  it("is always satisfied when no text is required", () => {
    expect(confirmTextMatches("", undefined)).toBe(true);
    expect(confirmTextMatches("anything", "")).toBe(true);
  });
});
