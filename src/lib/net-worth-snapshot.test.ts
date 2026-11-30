import { describe, expect, it } from "vitest";
import { isPlausibleClientMonth, mergeSnapshot, roundMoney } from "./net-worth-snapshot";

describe("isPlausibleClientMonth", () => {
  const now = new Date(Date.UTC(2026, 10, 30, 20, 0, 0)); // 30 Nov 2026 20:00 UTC (= 1 Dec in UTC+6)

  it("accepts the UTC month and its neighbours (client timezone skew)", () => {
    expect(isPlausibleClientMonth("2026-11", now)).toBe(true);
    expect(isPlausibleClientMonth("2026-12", now)).toBe(true); // BD user already in December
    expect(isPlausibleClientMonth("2026-10", now)).toBe(true); // UTC-12 user late on the 1st
  });

  it("rejects months further away", () => {
    expect(isPlausibleClientMonth("2027-01", now)).toBe(false);
    expect(isPlausibleClientMonth("2026-09", now)).toBe(false);
    expect(isPlausibleClientMonth("1999-01", now)).toBe(false);
    expect(isPlausibleClientMonth("2036-11", now)).toBe(false);
  });

  it("handles the year boundary", () => {
    const jan = new Date(Date.UTC(2027, 0, 1, 0, 30));
    expect(isPlausibleClientMonth("2026-12", jan)).toBe(true);
    expect(isPlausibleClientMonth("2027-02", jan)).toBe(true);
    expect(isPlausibleClientMonth("2026-11", jan)).toBe(false);
  });

  it("rejects malformed input", () => {
    for (const bad of ["", "2026-13", "2026-00", "2026-1", "2026-11-01", "garbage", "2026/11", " 2026-11"]) {
      expect(isPlausibleClientMonth(bad, now)).toBe(false);
    }
  });
});

describe("mergeSnapshot", () => {
  const snap = (month: string, netWorth = 1) => ({ month, assets: netWorth, liabilities: 0, netWorth });

  it("inserts in month order", () => {
    const out = mergeSnapshot([snap("2026-09"), snap("2026-11")], snap("2026-10"));
    expect(out.map((s) => s.month)).toEqual(["2026-09", "2026-10", "2026-11"]);
  });

  it("never overwrites an existing month and returns the same array", () => {
    const list = [snap("2026-11", 5)];
    const out = mergeSnapshot(list, snap("2026-11", 99));
    expect(out).toBe(list);
    expect(out[0].netWorth).toBe(5);
  });

  it("strips extra fields and does not mutate the input", () => {
    const list: ReturnType<typeof snap>[] = [];
    const out = mergeSnapshot(list, { ...snap("2026-11"), userId: "u", id: "x" } as ReturnType<typeof snap>);
    expect(Object.keys(out[0]).sort()).toEqual(["assets", "liabilities", "month", "netWorth"]);
    expect(list).toHaveLength(0);
  });
});

describe("roundMoney", () => {
  it("rounds to 2 decimals", () => {
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(1234.567)).toBe(1234.57);
    expect(roundMoney(-5.004)).toBe(-5);
    expect(roundMoney(0)).toBe(0);
  });
});
