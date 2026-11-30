import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceDueDate, calcNextDueDate, daysUntilDue, isDueToday, isOverdue } from "./recurring";
import {
  addDays,
  addMonthsClamped,
  addYearsClamped,
  daysBetween,
  isDateOnly,
  parseDateForDisplay,
  parseLocalDate,
  toLocalDateString,
} from "@/utils/dates";
import { formatDate, formatDateShort, getDailyExpenses } from "@/utils";
import { Transaction } from "@/types";

const originalTZ = process.env.TZ;
afterEach(() => {
  vi.useRealTimers();
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
});

// Zones chosen for: no DST (Dhaka), northern DST (LA, London), southern DST (Sydney),
// midnight-DST (Sao Paulo had DST starting at 00:00 until 2019), UTC.
const ZONES = ["Asia/Dhaka", "UTC", "America/Los_Angeles", "Europe/London", "Australia/Sydney", "America/Sao_Paulo"];

function noon(tz: string, y: number, m: number, d: number) {
  process.env.TZ = tz;
  vi.useFakeTimers();
  vi.setSystemTime(new Date(y, m - 1, d, 12));
}

function series(freq: Parameters<typeof advanceDueDate>[0], start: string, count: number, anchor?: string): string[] {
  const out = [start];
  for (let i = 1; i < count; i++) out.push(advanceDueDate(freq, out[i - 1], anchor));
  return out;
}

describe.each(ZONES)("series across DST and year boundary in %s", (tz) => {
  it("daily series advances exactly one calendar day each step over 800 days (DST in both hemispheres)", () => {
    process.env.TZ = tz;
    const s = series("daily", "2024-01-01", 800);
    for (let i = 1; i < s.length; i++) {
      expect(daysBetween(s[i - 1], s[i])).toBe(1);
    }
    expect(s[366]).toBe("2025-01-01"); // 2024 is leap
    expect(s[799]).toBe(addDays("2024-01-01", 799));
  });

  it("weekly series keeps the weekday and steps 7 days across DST and the year end", () => {
    process.env.TZ = tz;
    const s = series("weekly", "2025-02-27", 80);
    const wd = parseLocalDate(s[0]).getDay();
    for (let i = 1; i < s.length; i++) {
      expect(daysBetween(s[i - 1], s[i])).toBe(7);
      expect(parseLocalDate(s[i]).getDay()).toBe(wd);
    }
    expect(s).toContain("2025-12-25"); // 2025-02-27 + 43 weeks
    expect(s).toContain("2026-01-01");
  });

  it("weekly series that starts the day before a US/EU/AU DST change", () => {
    process.env.TZ = tz;
    for (const start of ["2025-03-08", "2025-03-29", "2025-10-25", "2025-11-01", "2025-04-05", "2025-10-04"]) {
      const s = series("weekly", start, 6);
      for (let i = 1; i < s.length; i++) expect(daysBetween(s[i - 1], s[i])).toBe(7);
    }
  });

  it("yearly series across leap and non-leap years with a Dec 31 and a Feb 29 start", () => {
    process.env.TZ = tz;
    expect(series("yearly", "2024-12-31", 4)).toEqual(["2024-12-31", "2025-12-31", "2026-12-31", "2027-12-31"]);
    expect(series("yearly", "2024-02-29", 6, "2024-02-29")).toEqual([
      "2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29", "2029-02-28",
    ]);
  });

  it("monthly series across the year boundary", () => {
    process.env.TZ = tz;
    expect(series("monthly", "2025-11-15", 4, "2025-11-15")).toEqual(["2025-11-15", "2025-12-15", "2026-01-15", "2026-02-15"]);
    expect(series("monthly", "2025-12-31", 3, "2025-12-31")).toEqual(["2025-12-31", "2026-01-31", "2026-02-28"]);
  });

  it.each([29, 30, 31])("monthly series starting on the %ith for 14 months does not drift (with anchor)", (day) => {
    process.env.TZ = tz;
    const start = `2025-01-${day}`;
    const s = series("monthly", start, 15, start); // start + 14 steps
    s.forEach((d, i) => {
      const total = 2025 * 12 + 0 + i;
      const y = Math.floor(total / 12);
      const m = total - y * 12; // 0-based
      const last = new Date(y, m + 1, 0).getDate();
      expect(d).toBe(`${y}-${String(m + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`);
    });
    // spot checks incl. leap-free Feb 2025 and Feb 2026
    expect(s[1]).toBe(day === 29 || day === 30 || day === 31 ? "2025-02-28" : "");
    expect(s[13]).toBe("2026-02-28");
    expect(s[14]).toBe(`2026-03-${day}`);
  });

  it("monthly series on the 31st in a leap-year February", () => {
    process.env.TZ = tz;
    const s = series("monthly", "2024-01-31", 4, "2024-01-31");
    expect(s).toEqual(["2024-01-31", "2024-02-29", "2024-03-31", "2024-04-30"]);
  });

  it("calcNextDueDate agrees with stepping advanceDueDate+anchor one period at a time", () => {
    for (const day of [29, 30, 31]) {
      const start = `2025-01-${day}`;
      const stepped = series("monthly", start, 20, start);
      // pretend today is each step date; the next due from start must be that step
      for (const target of stepped.slice(1)) {
        noon(tz, ...(target.split("-").map(Number) as [number, number, number]));
        expect(calcNextDueDate("monthly", start)).toBe(target);
        vi.useRealTimers();
      }
    }
  });
});

describe("advanceDueDate without anchor (backward compatibility)", () => {
  it("two-argument calls still work for every frequency", () => {
    expect(advanceDueDate("daily", "2025-03-09")).toBe("2025-03-10");
    expect(advanceDueDate("weekly", "2025-03-09")).toBe("2025-03-16");
    expect(advanceDueDate("monthly", "2025-03-09")).toBe("2025-04-09");
    expect(advanceDueDate("yearly", "2025-03-09")).toBe("2026-03-09");
  });

  it("monthly without anchor clamps and then stays on the clamped day (documented, expected drift)", () => {
    // Without the series start date the original day is unknowable.
    expect(series("monthly", "2025-01-31", 4)).toEqual(["2025-01-31", "2025-02-28", "2025-03-28", "2025-04-28"]);
  });

  it("anchor smaller than the current day never moves the date earlier", () => {
    expect(advanceDueDate("monthly", "2025-03-31", "2025-01-15")).toBe("2025-04-30");
    expect(advanceDueDate("monthly", "2025-03-20", "2025-01-15")).toBe("2025-04-20");
  });

  it("empty / undefined / timestamp / impossible anchors are ignored", () => {
    expect(advanceDueDate("monthly", "2025-01-31", "")).toBe("2025-02-28");
    expect(advanceDueDate("monthly", "2025-01-31", undefined)).toBe("2025-02-28");
    expect(advanceDueDate("monthly", "2025-01-31", "2025-02-30")).toBe("2025-02-28");
    expect(advanceDueDate("monthly", "2025-01-28", "2025-01-31T00:00:00Z")).toBe("2025-02-28");
  });

  it("anchor is ignored by daily and weekly", () => {
    expect(advanceDueDate("daily", "2025-03-09", "2025-01-31")).toBe("2025-03-10");
    expect(advanceDueDate("weekly", "2025-03-09", "2025-01-31")).toBe("2025-03-16");
  });
});

describe("parseLocalDate / isDateOnly with bad input", () => {
  const BAD = [
    "", " ", "abc", "2025", "2025-03", "2025-3-10", "25-03-10", "2025/03/10", "2025-03-10 ", " 2025-03-10",
    "2025-03-10T00:00:00", "2025-03-10T00:00:00Z", "2025-00-10", "2025-13-10", "2025-03-00", "2025-03-32",
    "2025-02-29", "2100-02-29", "2025-04-31", "0000-00-00", "2025-03-10\n", "２０２５-03-10", "-2025-03-10",
  ];
  it.each(BAD)("rejects %j", (s) => {
    expect(isDateOnly(s)).toBe(false);
    expect(Number.isNaN(parseLocalDate(s).getTime())).toBe(true);
  });

  it("accepts leap days, including the century rule", () => {
    expect(isDateOnly("2000-02-29")).toBe(true);
    expect(isDateOnly("2024-02-29")).toBe(true);
    expect(isDateOnly("1900-02-29")).toBe(false);
  });

  it("does not throw on non-string runtime input", () => {
    // @ts-expect-error runtime robustness: store data may be corrupt
    expect(Number.isNaN(parseLocalDate(undefined).getTime())).toBe(true);
    // @ts-expect-error runtime robustness
    expect(Number.isNaN(parseLocalDate(null).getTime())).toBe(true);
  });

  it("year 0001-0099 is not remapped to 19xx (documents behaviour)", () => {
    // new Date(y, ...) maps 0..99 to 1900..1999; the regex allows 0050-01-01.
    const d = parseLocalDate("0050-01-01");
    expect(isDateOnly("0050-01-01")).toBe(false); // probe year 1950 != 50 so rejected
    expect(Number.isNaN(d.getTime())).toBe(true);
  });

  it("helpers on a bad date yield an unusable value rather than a plausible wrong date (documents behaviour)", () => {
    expect(isDateOnly(addDays("garbage", 1))).toBe(false);
    expect(addDays("garbage", 1)).toBe("garbage");
    expect(Number.isNaN(daysBetween("garbage", "2025-01-01"))).toBe(true);
    expect(formatDate("2025-02-30")).toBe("Invalid Date");
  });

  it("parseDateForDisplay falls back to native parsing for non date-only strings", () => {
    expect(parseDateForDisplay("2025-03-10T12:00:00Z").getTime()).toBe(Date.UTC(2025, 2, 10, 12));
    expect(Number.isNaN(parseDateForDisplay("nonsense").getTime())).toBe(true);
  });
});

describe.each(["America/Los_Angeles", "Pacific/Honolulu", "Asia/Dhaka", "Pacific/Kiritimati"])(
  "date-only display and grouping in %s",
  (tz) => {
    const tx = (id: string, date: string, amount: number, type: Transaction["type"] = "expense") =>
      ({ id, title: id, amount, type, category: "c", date, notes: "" }) as Transaction;

    it("formatDate / formatDateShort show the stored day", () => {
      process.env.TZ = tz;
      expect(formatDate("2025-03-10")).toBe("Mar 10, 2025");
      expect(formatDate("2025-01-01")).toBe("Jan 1, 2025");
      expect(formatDate("2025-12-31")).toBe("Dec 31, 2025");
      expect(formatDateShort("2025-03-01")).toBe("Mar 1");
    });

    it("getDailyExpenses groups on the stored day, first and last day of month", () => {
      process.env.TZ = tz;
      const txs = [
        tx("a", "2025-03-01", 10),
        tx("b", "2025-03-01", 5),
        tx("c", "2025-03-31", 7),
        tx("d", "2025-03-15", 3, "income"),
        tx("e", "2025-04-01", 99),
      ];
      expect(getDailyExpenses(txs, "2025-03")).toEqual({ 1: 15, 31: 7 });
    });

    it("calendar-style day extraction equals the string day for all days of a DST month", () => {
      process.env.TZ = tz;
      for (let d = 1; d <= 31; d++) {
        const s = `2025-03-${String(d).padStart(2, "0")}`;
        expect(parseDateForDisplay(s).getDate()).toBe(d);
      }
      for (let d = 1; d <= 30; d++) {
        const s = `2025-11-${String(d).padStart(2, "0")}`;
        expect(parseDateForDisplay(s).getDate()).toBe(d);
      }
    });
  },
);

describe("roundtrip of every day for several years in every zone", () => {
  it.each(ZONES)("toLocalDateString(parseLocalDate(s)) === s in %s for 2023-01-01..2028-12-31", (tz) => {
    process.env.TZ = tz;
    let s = "2023-01-01";
    for (let i = 0; i < 2192; i++) {
      expect(toLocalDateString(parseLocalDate(s))).toBe(s);
      s = addDays(s, 1);
    }
    expect(s).toBe("2029-01-01");
  });
});

describe("month/year helpers", () => {
  it("addMonthsClamped handles negative months and large offsets", () => {
    expect(addMonthsClamped("2025-03-31", -1)).toBe("2025-02-28");
    expect(addMonthsClamped("2025-01-31", -2)).toBe("2024-11-30");
    expect(addMonthsClamped("2025-01-31", 25)).toBe("2027-02-28");
    expect(addMonthsClamped("2025-01-15", -13)).toBe("2023-12-15");
    expect(addMonthsClamped("2025-01-31", 0)).toBe("2025-01-31");
  });
  it("addYearsClamped negative", () => {
    expect(addYearsClamped("2024-02-29", -1)).toBe("2023-02-28");
    expect(addYearsClamped("2024-02-29", -4)).toBe("2020-02-29");
  });
});

describe("goals days remaining (daysBetween(todayLocal, deadline))", () => {
  it.each(ZONES)("is an exact integer, DST-safe, in %s", (tz) => {
    // 23:59 local on 8 Mar 2025 -> deadline 10 Mar: always 2 whole days regardless of DST
    process.env.TZ = tz;
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 2, 8, 23, 59));
    expect(daysBetween("2025-03-08", "2025-03-10")).toBe(2);
    expect(daysBetween("2025-03-10", "2025-03-08")).toBe(-2);
    expect(daysBetween("2025-03-08", "2025-03-08")).toBe(0);
    expect(daysBetween("2025-10-25", "2025-11-02")).toBe(8);
    expect(daysBetween("2024-12-31", "2025-12-31")).toBe(365);
  });
});

describe("overdue by several periods (documents current behaviour)", () => {
  it("calcNextDueDate skips every missed period and lands on the first future/today date", () => {
    noon("Asia/Dhaka", 2025, 6, 15);
    expect(calcNextDueDate("monthly", "2025-01-10")).toBe("2025-07-10");
    expect(calcNextDueDate("daily", "2025-06-01")).toBe("2025-06-15");
    expect(calcNextDueDate("weekly", "2025-05-01")).toBe("2025-06-19");
    expect(calcNextDueDate("yearly", "2020-06-14")).toBe("2026-06-14");
  });

  it("advanceDueDate advances ONE period only, so an item overdue by 3 months stays overdue after applying once", () => {
    noon("Asia/Dhaka", 2025, 6, 15);
    const next = advanceDueDate("monthly", "2025-03-10", "2025-03-10");
    expect(next).toBe("2025-04-10");
    expect(isOverdue(next)).toBe(true); // catch-up is T21's scope, not T03's
    expect(daysUntilDue(next)).toBe(-66);
    expect(isDueToday(next)).toBe(false);
  });

  it("repeated advance catches up one period per call and stops on the first non-overdue date", () => {
    noon("America/Los_Angeles", 2025, 6, 15);
    let due = "2025-03-31";
    let applied = 0;
    while (isOverdue(due) || isDueToday(due)) {
      due = advanceDueDate("monthly", due, "2025-03-31");
      applied++;
      if (applied > 20) throw new Error("runaway");
    }
    expect(applied).toBe(3); // Apr 30, May 31, Jun 30
    expect(due).toBe("2025-06-30");
  });
});

describe("calcNextDueDate edge cases", () => {
  it("empty string start date falls back to today", () => {
    noon("Asia/Dhaka", 2025, 3, 10);
    expect(calcNextDueDate("monthly", "")).toBe("2025-03-10");
  });

  it("terminates for a far past start (daily over ~10 years)", () => {
    noon("America/Los_Angeles", 2025, 3, 10);
    expect(calcNextDueDate("daily", "2015-03-10")).toBe("2025-03-10");
  });

  it("at 23:59:59 local the item due today is not overdue, at 00:00:00 next day it is", () => {
    process.env.TZ = "America/Los_Angeles";
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 2, 10, 23, 59, 59));
    expect(isOverdue("2025-03-10")).toBe(false);
    vi.setSystemTime(new Date(2025, 2, 11, 0, 0, 0));
    expect(isOverdue("2025-03-10")).toBe(true);
  });
});
