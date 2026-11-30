import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceDueDate, calcNextDueDate, daysUntilDue, isDueToday, isOverdue, resolveDueDate } from "./recurring";

const originalTZ = process.env.TZ;

function at(tz: string, instant: string) {
  process.env.TZ = tz;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(instant));
}

afterEach(() => {
  vi.useRealTimers();
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
});

// 12:00 local on the given calendar date, built in local time so it holds in any TZ.
function noonLocal(y: number, m: number, d: number) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(y, m - 1, d, 12, 0, 0));
}

describe("advanceDueDate", () => {
  it("daily and weekly cross month and year boundaries", () => {
    expect(advanceDueDate("daily", "2025-12-31")).toBe("2026-01-01");
    expect(advanceDueDate("daily", "2024-02-28")).toBe("2024-02-29");
    expect(advanceDueDate("weekly", "2025-12-29")).toBe("2026-01-05");
  });

  it("monthly clamps month-end instead of drifting into the next month", () => {
    expect(advanceDueDate("monthly", "2025-01-31")).toBe("2025-02-28");
    expect(advanceDueDate("monthly", "2024-01-31")).toBe("2024-02-29");
    expect(advanceDueDate("monthly", "2025-12-15")).toBe("2026-01-15");
  });

  it("monthly with the start date as anchor recovers the 31st", () => {
    let due = "2025-01-31";
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      due = advanceDueDate("monthly", due, "2025-01-31");
      seen.push(due);
    }
    expect(seen).toEqual(["2025-02-28", "2025-03-31", "2025-04-30", "2025-05-31", "2025-06-30"]);
  });

  it("yearly clamps Feb 29 and returns to it in leap years", () => {
    expect(advanceDueDate("yearly", "2024-02-29")).toBe("2025-02-28");
    expect(advanceDueDate("yearly", "2025-02-28", "2024-02-29")).toBe("2026-02-28");
    expect(advanceDueDate("yearly", "2027-02-28", "2024-02-29")).toBe("2028-02-29");
  });

  it("ignores an invalid anchor", () => {
    expect(advanceDueDate("monthly", "2025-01-31", "nope")).toBe("2025-02-28");
  });
});

describe("calcNextDueDate", () => {
  it("returns the base date when it is today or later", () => {
    noonLocal(2025, 3, 10);
    expect(calcNextDueDate("monthly", "2025-03-10")).toBe("2025-03-10");
    expect(calcNextDueDate("monthly", "2025-04-01")).toBe("2025-04-01");
  });

  it("defaults to today (local) without a start date", () => {
    noonLocal(2025, 3, 10);
    expect(calcNextDueDate("weekly")).toBe("2025-03-10");
  });

  it("rolls monthly forward from the original day", () => {
    noonLocal(2025, 3, 10);
    expect(calcNextDueDate("monthly", "2025-01-31")).toBe("2025-03-31");
    expect(calcNextDueDate("monthly", "2025-01-15")).toBe("2025-03-15");
    expect(calcNextDueDate("monthly", "2025-02-10")).toBe("2025-03-10");
  });

  it("rolls forward to the clamped month end", () => {
    noonLocal(2025, 2, 20);
    expect(calcNextDueDate("monthly", "2025-01-31")).toBe("2025-02-28");
    noonLocal(2024, 2, 20);
    expect(calcNextDueDate("monthly", "2024-01-31")).toBe("2024-02-29");
  });

  it("rolls daily, weekly and yearly forward", () => {
    noonLocal(2025, 3, 10);
    expect(calcNextDueDate("daily", "2025-03-01")).toBe("2025-03-10");
    expect(calcNextDueDate("weekly", "2025-02-24")).toBe("2025-03-10");
    expect(calcNextDueDate("weekly", "2025-02-25")).toBe("2025-03-11");
    expect(calcNextDueDate("yearly", "2023-03-10")).toBe("2025-03-10");
    expect(calcNextDueDate("yearly", "2023-03-11")).toBe("2025-03-11");
    expect(calcNextDueDate("yearly", "2024-03-11")).toBe("2025-03-11");
  });

  it("yearly Feb 29 start lands on Feb 28 in a non-leap year, then Feb 29 in a leap year", () => {
    noonLocal(2025, 1, 10);
    expect(calcNextDueDate("yearly", "2024-02-29")).toBe("2025-02-28");
    noonLocal(2028, 1, 10);
    expect(calcNextDueDate("yearly", "2024-02-29")).toBe("2028-02-29");
  });

  it("uses the local date at 01:30 in Asia/Dhaka (UTC date is still the day before)", () => {
    at("Asia/Dhaka", "2025-03-09T19:30:00Z"); // 10 Mar 01:30 local
    expect(calcNextDueDate("monthly", "2025-03-10")).toBe("2025-03-10");
    expect(calcNextDueDate("daily", "2025-03-09")).toBe("2025-03-10");
  });
});

describe("isDueToday / isOverdue / daysUntilDue", () => {
  it("at 01:30 in Asia/Dhaka, an item due that local day is due today, not tomorrow", () => {
    at("Asia/Dhaka", "2025-03-09T19:30:00Z"); // 10 Mar 01:30 local
    expect(isDueToday("2025-03-10")).toBe(true);
    expect(isOverdue("2025-03-10")).toBe(false);
    expect(isOverdue("2025-03-09")).toBe(true);
    expect(daysUntilDue("2025-03-10")).toBe(0);
    expect(daysUntilDue("2025-03-11")).toBe(1);
    expect(daysUntilDue("2025-03-09")).toBe(-1);
  });

  it("gives the same answers late evening in America/Los_Angeles", () => {
    at("America/Los_Angeles", "2025-03-11T06:30:00Z"); // 10 Mar 23:30 local
    expect(isDueToday("2025-03-10")).toBe(true);
    expect(isOverdue("2025-03-10")).toBe(false);
    expect(daysUntilDue("2025-03-10")).toBe(0);
    expect(daysUntilDue("2025-03-12")).toBe(2);
  });

  it("handles missing values", () => {
    expect(isDueToday(undefined)).toBe(false);
    expect(isOverdue(undefined)).toBe(false);
    expect(daysUntilDue(undefined)).toBeNull();
  });

  it("daysUntilDue is exact across a DST change", () => {
    at("America/Los_Angeles", "2025-03-08T20:00:00Z"); // 8 Mar 12:00 PST
    expect(daysUntilDue("2025-03-10")).toBe(2);
  });
});

describe("malformed dates", () => {
  const BAD = ["2025-02-30", "2025-1-5", "05/01/2025", "garbage", "2025-03-10T00:00:00Z"];

  it.each(BAD)("calcNextDueDate(%j) terminates quickly and falls back to today", (bad) => {
    noonLocal(2025, 3, 10);
    for (const freq of ["daily", "weekly", "monthly", "yearly"] as const) {
      expect(calcNextDueDate(freq, bad)).toBe("2025-03-10");
    }
  }, 1000);

  it.each(BAD)("advanceDueDate(%j) returns the input unchanged for every frequency", (bad) => {
    for (const freq of ["daily", "weekly", "monthly", "yearly"] as const) {
      expect(advanceDueDate(freq, bad)).toBe(bad);
    }
  });

  it("daysUntilDue is null for a malformed date, so the UI never shows NaN", () => {
    noonLocal(2025, 3, 10);
    expect(daysUntilDue("2025-02-30")).toBeNull();
    expect(daysUntilDue("garbage")).toBeNull();
  });

  it("a very old start date terminates and is exact (direct step estimate)", () => {
    noonLocal(2025, 3, 10);
    expect(calcNextDueDate("daily", "1990-01-01")).toBe("2025-03-10");
    expect(calcNextDueDate("weekly", "1990-01-01")).toBe("2025-03-10"); // both Mondays
    expect(calcNextDueDate("weekly", "1990-01-02")).toBe("2025-03-11");
    expect(calcNextDueDate("monthly", "1990-01-31")).toBe("2025-03-31");
    expect(calcNextDueDate("yearly", "1990-02-28")).toBe("2026-02-28");
  }, 1000);

  it("roll-forward start estimate never skips the correct date", () => {
    noonLocal(2025, 3, 10);
    expect(calcNextDueDate("monthly", "2025-02-09")).toBe("2025-04-09");
    expect(calcNextDueDate("monthly", "2025-02-10")).toBe("2025-03-10");
    expect(calcNextDueDate("monthly", "2025-02-11")).toBe("2025-03-11");
    expect(calcNextDueDate("yearly", "2024-03-09")).toBe("2026-03-09");
    expect(calcNextDueDate("yearly", "2024-03-10")).toBe("2025-03-10");
    expect(calcNextDueDate("weekly", "2025-03-09")).toBe("2025-03-16");
  });
});

describe("resolveDueDate (shared by dashboard and server apply)", () => {
  it("prefers a valid stored nextDueDate", () => {
    expect(resolveDueDate({ frequency: "monthly", startDate: "2026-01-01", nextDueDate: "2026-03-03" }, "2026-11-30")).toBe("2026-03-03");
  });
  it("ignores a malformed stored date and rolls forward from the start date (undefined or null alike)", () => {
    const base = { frequency: "monthly" as const, startDate: "2026-01-31" };
    expect(resolveDueDate({ ...base, nextDueDate: "03/03/2026" }, "2026-11-30")).toBe("2026-11-30");
    expect(resolveDueDate({ ...base, nextDueDate: null }, "2026-11-30")).toBe("2026-11-30");
    expect(resolveDueDate({ ...base }, "2026-11-30")).toBe("2026-11-30");
  });
  it("uses today when there is no start date", () => {
    expect(resolveDueDate({ frequency: "weekly", startDate: null, nextDueDate: null }, "2026-11-30")).toBe("2026-11-30");
    expect(resolveDueDate({ frequency: "weekly" }, "2026-11-30")).toBe("2026-11-30");
  });
});
