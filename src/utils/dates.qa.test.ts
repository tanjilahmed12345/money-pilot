import { describe, expect, it } from "vitest";
import { shiftMonthKey, isMonthKey } from "./dates";
describe("QA T24 shiftMonthKey", () => {
  it("year boundaries", () => {
    expect(shiftMonthKey("2027-01", -1)).toBe("2026-12");
    expect(shiftMonthKey("2026-12", 1)).toBe("2027-01");
    expect(shiftMonthKey("2027-01", -13)).toBe("2025-12");
    expect(shiftMonthKey("2026-03", -1)).toBe("2026-02");
    expect(shiftMonthKey("2024-03", -1)).toBe("2024-02");
  });
  it("invalid input unchanged", () => {
    expect(shiftMonthKey("", -1)).toBe("");
    expect(shiftMonthKey("2026-13", -1)).toBe("2026-13");
  });
  it("isMonthKey rejects junk", () => {
    for (const s of ["2026-00", "2026-13", "2026-1", "2026-01-01", "", " 2026-01"]) expect(isMonthKey(s)).toBe(false);
  });
});

import { isMonthKey as isMonthKeyBounded, shiftMonthKey as shiftBounded } from "./dates";
describe("month key year bounds", () => {
  it("rejects years outside 1900-2100 and leaves them unshifted", () => {
    expect(isMonthKeyBounded("0001-02")).toBe(false);
    expect(isMonthKeyBounded("2101-01")).toBe(false);
    expect(isMonthKeyBounded("1900-01")).toBe(true);
    expect(shiftBounded("0001-02", -1)).toBe("0001-02");
  });
});
