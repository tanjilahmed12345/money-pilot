import { describe, expect, it } from "vitest";
import {
  MAX_CATCH_UP,
  enumerateOccurrences,
  isPlausibleClientDate,
  occurrenceId,
  resolveDueDate,
} from "./recurring-apply";

const item = (over: Partial<Parameters<typeof enumerateOccurrences>[0]> = {}) => ({
  frequency: "monthly" as const,
  startDate: "2026-01-15",
  nextDueDate: "2026-01-15",
  ...over,
});

describe("enumerateOccurrences", () => {
  it("nothing is due before the due date", () => {
    const p = enumerateOccurrences(item({ nextDueDate: "2026-12-01" }), "2026-11-30");
    expect(p).toEqual({ occurrences: [], nextDueDate: "2026-12-01", truncated: false });
  });

  it("due exactly today applies once and moves one period on", () => {
    const p = enumerateOccurrences(item({ nextDueDate: "2026-11-15" }), "2026-11-15");
    expect(p).toEqual({ occurrences: ["2026-11-15"], nextDueDate: "2026-12-15", truncated: false });
  });

  it("3 months overdue gives 3 dated occurrences and a due date past today", () => {
    const p = enumerateOccurrences(item({ nextDueDate: "2026-09-15" }), "2026-11-30");
    expect(p.occurrences).toEqual(["2026-09-15", "2026-10-15", "2026-11-15"]);
    expect(p.nextDueDate).toBe("2026-12-15");
    expect(p.truncated).toBe(false);
  });

  it("31st anchor survives short months (Jan 31, Feb 28, Mar 31, Apr 30, May 31)", () => {
    const p = enumerateOccurrences(
      item({ startDate: "2026-01-31", nextDueDate: "2026-01-31" }),
      "2026-05-31"
    );
    expect(p.occurrences).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
    expect(p.nextDueDate).toBe("2026-06-30");
  });

  it("leap-year February for a 29th/31st anchor", () => {
    const p = enumerateOccurrences(
      item({ startDate: "2027-12-31", nextDueDate: "2027-12-31" }),
      "2028-03-31"
    );
    expect(p.occurrences).toEqual(["2027-12-31", "2028-01-31", "2028-02-29", "2028-03-31"]);
  });

  it("weekly and daily step by 7 and 1 days", () => {
    expect(
      enumerateOccurrences(item({ frequency: "weekly", nextDueDate: "2026-11-02" }), "2026-11-20").occurrences
    ).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
    expect(
      enumerateOccurrences(item({ frequency: "daily", nextDueDate: "2026-11-28" }), "2026-11-30").occurrences
    ).toEqual(["2026-11-28", "2026-11-29", "2026-11-30"]);
  });

  it("yearly keeps Feb 29 on leap years", () => {
    const p = enumerateOccurrences(
      item({ frequency: "yearly", startDate: "2024-02-29", nextDueDate: "2024-02-29" }),
      "2028-03-01"
    );
    expect(p.occurrences).toEqual(["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
  });

  it("caps the catch-up, keeps the oldest, and reports truncation", () => {
    const p = enumerateOccurrences(item({ frequency: "daily", nextDueDate: "2026-10-01" }), "2026-11-30");
    expect(p.occurrences).toHaveLength(MAX_CATCH_UP);
    expect(p.occurrences[0]).toBe("2026-10-01");
    expect(p.occurrences[MAX_CATCH_UP - 1]).toBe("2026-10-24");
    expect(p.nextDueDate).toBe("2026-10-25");
    expect(p.truncated).toBe(true);
  });

  it("exactly at the cap is not truncated", () => {
    const p = enumerateOccurrences(item({ frequency: "daily", nextDueDate: "2026-11-07" }), "2026-11-30");
    expect(p.occurrences).toHaveLength(24);
    expect(p.nextDueDate).toBe("2026-12-01");
    expect(p.truncated).toBe(false);
  });

  it("honours a custom cap", () => {
    const p = enumerateOccurrences(item({ nextDueDate: "2026-01-15" }), "2026-11-30", 2);
    expect(p.occurrences).toEqual(["2026-01-15", "2026-02-15"]);
    expect(p.nextDueDate).toBe("2026-03-15");
    expect(p.truncated).toBe(true);
  });

  it("a very old due date still terminates after the cap", () => {
    const p = enumerateOccurrences(item({ frequency: "daily", startDate: "1900-01-01", nextDueDate: "1900-01-01" }), "2026-11-30");
    expect(p.occurrences).toHaveLength(MAX_CATCH_UP);
    expect(p.truncated).toBe(true);
  });

  it("missing nextDueDate: recomputed from startDate, never back-fills past periods", () => {
    // startDate long ago: the next upcoming occurrence is not due yet
    expect(
      enumerateOccurrences(item({ startDate: "2026-01-20", nextDueDate: null }), "2026-11-30")
    ).toEqual({ occurrences: [], nextDueDate: "2026-12-20", truncated: false });
    // startDate today: due now
    expect(
      enumerateOccurrences(item({ startDate: "2026-11-30", nextDueDate: null }), "2026-11-30").occurrences
    ).toEqual(["2026-11-30"]);
  });

  it("malformed nextDueDate is treated like a missing one", () => {
    for (const bad of ["", "2026-02-30", "05/01/2026", "garbage", "2026-1-5"]) {
      expect(
        enumerateOccurrences(item({ startDate: "2026-11-30", nextDueDate: bad }), "2026-11-30").occurrences
      ).toEqual(["2026-11-30"]);
    }
  });

  it("neither date usable: due today, applied once", () => {
    const p = enumerateOccurrences(item({ startDate: null, nextDueDate: null }), "2026-11-30");
    expect(p.occurrences).toEqual(["2026-11-30"]);
    expect(p.nextDueDate).toBe("2026-12-30");
  });
});

describe("resolveDueDate", () => {
  it("prefers a valid stored date", () => {
    expect(resolveDueDate(item({ nextDueDate: "2026-03-03" }), "2026-11-30")).toBe("2026-03-03");
  });
  it("falls back to the first occurrence on or after today", () => {
    expect(resolveDueDate(item({ startDate: "2026-01-31", nextDueDate: null }), "2026-11-30")).toBe("2026-11-30"); // Nov 30 is the clamped 31st
  });
});

describe("occurrenceId", () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("is a valid version-5 layout UUID", () => {
    expect(occurrenceId("u1", "r1", "2026-11-15")).toMatch(UUID);
  });

  it("is deterministic and differs per user, item and date", () => {
    const base = occurrenceId("u1", "r1", "2026-11-15");
    expect(occurrenceId("u1", "r1", "2026-11-15")).toBe(base);
    expect(occurrenceId("u2", "r1", "2026-11-15")).not.toBe(base);
    expect(occurrenceId("u1", "r2", "2026-11-15")).not.toBe(base);
    expect(occurrenceId("u1", "r1", "2026-11-16")).not.toBe(base);
  });

  it("does not collide across delimiter-shifted inputs", () => {
    expect(occurrenceId("a:b", "c", "2026-01-01")).not.toBe(occurrenceId("a", "b:c", "2026-01-01"));
  });
});

describe("isPlausibleClientDate", () => {
  const now = new Date(Date.UTC(2026, 10, 30, 20, 0, 0)); // 2026-11-30 20:00 UTC

  it("accepts the UTC date and one day either side", () => {
    expect(isPlausibleClientDate("2026-11-30", now)).toBe(true);
    expect(isPlausibleClientDate("2026-12-01", now)).toBe(true); // UTC+6 already past midnight
    expect(isPlausibleClientDate("2026-11-29", now)).toBe(true);
  });

  it("rejects further away, malformed and impossible dates", () => {
    for (const d of ["2026-12-02", "2026-11-28", "2025-11-30", "2026-02-30", "2026-11-3", "", "2026-11-30T00:00:00Z", "abc"]) {
      expect(isPlausibleClientDate(d, now)).toBe(false);
    }
  });

  it("handles month and year boundaries", () => {
    const ny = new Date(Date.UTC(2026, 11, 31, 23, 0, 0));
    expect(isPlausibleClientDate("2027-01-01", ny)).toBe(true);
    expect(isPlausibleClientDate("2027-01-02", ny)).toBe(false);
  });
});
