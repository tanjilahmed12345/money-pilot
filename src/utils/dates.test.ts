import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDays,
  addMonthsClamped,
  addMonthsToKey,
  addYearsClamped,
  currentMonthKey,
  daysBetween,
  isDateOnly,
  isMonthKey,
  monthKey,
  parseDateForDisplay,
  parseLocalDate,
  shiftMonthKey,
  todayLocal,
  toLocalDateString,
} from "./dates";
import { formatDate, formatDateShort, getCurrentMonth } from "./index";

const originalTZ = process.env.TZ;

function setTZ(tz: string | undefined) {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
}

afterEach(() => {
  vi.useRealTimers();
  setTZ(originalTZ);
});

// Each case is an instant (UTC) and the local calendar date/month it must map to in that zone.
const ZONE_CASES = [
  // 01:30 on 10 Mar in Dhaka (UTC+6) is still 9 Mar in UTC: the original bug.
  { tz: "Asia/Dhaka", instant: "2025-03-09T19:30:00Z", date: "2025-03-10", month: "2025-03" },
  // 00:30 on 1 Jan in Dhaka is 31 Dec 18:30 UTC: wrong month and year with UTC slicing.
  { tz: "Asia/Dhaka", instant: "2024-12-31T18:30:00Z", date: "2025-01-01", month: "2025-01" },
  { tz: "Asia/Dhaka", instant: "2025-03-10T17:59:00Z", date: "2025-03-10", month: "2025-03" },
  // 23:30 on 31 Jan in Los Angeles (UTC-8) is already 1 Feb in UTC.
  { tz: "America/Los_Angeles", instant: "2025-02-01T07:30:00Z", date: "2025-01-31", month: "2025-01" },
  { tz: "UTC", instant: "2025-03-09T19:30:00Z", date: "2025-03-09", month: "2025-03" },
];

describe.each(ZONE_CASES)("todayLocal / currentMonthKey in $tz at $instant", ({ tz, instant, date, month }) => {
  beforeEach(() => {
    setTZ(tz);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
  });

  it("todayLocal is the local calendar date", () => {
    expect(todayLocal()).toBe(date);
  });

  it("currentMonthKey and getCurrentMonth are the local month", () => {
    expect(currentMonthKey()).toBe(month);
    expect(getCurrentMonth()).toBe(month);
  });
});

describe("Asia/Dhaka regression: UTC slicing is wrong, local helpers are right", () => {
  it("01:30 local differs from the UTC date", () => {
    setTZ("Asia/Dhaka");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-03-09T19:30:00Z"));
    expect(new Date().toISOString().split("T")[0]).toBe("2025-03-09"); // old, buggy result
    expect(todayLocal()).toBe("2025-03-10");
  });
});

describe("toLocalDateString / monthKey", () => {
  it("zero-pads and uses local components", () => {
    expect(toLocalDateString(new Date(2025, 0, 5, 0, 0, 0))).toBe("2025-01-05");
    expect(toLocalDateString(new Date(2025, 11, 31, 23, 59, 59))).toBe("2025-12-31");
    expect(monthKey(new Date(2025, 8, 30, 23, 59))).toBe("2025-09");
  });

  it("handles leap days", () => {
    expect(toLocalDateString(new Date(2024, 1, 29, 12))).toBe("2024-02-29");
  });
});

describe("addMonthsToKey", () => {
  it("steps across year boundaries and never overflows on day 31", () => {
    const jan31 = new Date(2025, 0, 31, 12);
    expect(addMonthsToKey(jan31, 1)).toBe("2025-02");
    expect(addMonthsToKey(jan31, -1)).toBe("2024-12");
    expect(addMonthsToKey(jan31, -13)).toBe("2023-12");
    expect(addMonthsToKey(new Date(2025, 11, 15), 1)).toBe("2026-01");
  });
});

describe("parseLocalDate", () => {
  it("returns local midnight with matching local getters in any timezone", () => {
    for (const tz of ["Asia/Dhaka", "America/Los_Angeles", "UTC"]) {
      setTZ(tz);
      const d = parseLocalDate("2025-03-10");
      expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2025, 2, 10]);
      expect([d.getHours(), d.getMinutes()]).toEqual([0, 0]);
    }
  });

  it("round-trips through toLocalDateString", () => {
    for (const tz of ["Asia/Dhaka", "America/Los_Angeles", "UTC"]) {
      setTZ(tz);
      for (const s of ["2024-02-29", "2025-01-01", "2025-12-31", "2025-03-09"]) {
        expect(toLocalDateString(parseLocalDate(s))).toBe(s);
      }
    }
  });

  it("returns an Invalid Date for malformed or non-existent dates", () => {
    for (const s of ["", "2025-3-1", "2025-02-30", "2025-13-01", "2023-02-29", "garbage", "2025-03-10T10:00:00Z"]) {
      expect(Number.isNaN(parseLocalDate(s).getTime())).toBe(true);
    }
  });

  it("isDateOnly accepts real dates only", () => {
    expect(isDateOnly("2024-02-29")).toBe(true);
    expect(isDateOnly("2025-02-29")).toBe(false);
    expect(isDateOnly("2025-03-10T00:00:00Z")).toBe(false);
  });

  it("the old new Date(YYYY-MM-DD) parse reads as the previous day west of UTC", () => {
    setTZ("America/Los_Angeles");
    expect(new Date("2025-03-10").getDate()).toBe(9); // old, buggy result
    expect(parseLocalDate("2025-03-10").getDate()).toBe(10);
  });
});

describe("display helpers keep the stored day in every timezone", () => {
  it.each(["Asia/Dhaka", "America/Los_Angeles", "UTC"])("formatDate / formatDateShort in %s", (tz) => {
    setTZ(tz);
    expect(formatDate("2025-03-10")).toBe("Mar 10, 2025");
    expect(formatDateShort("2025-03-10")).toBe("Mar 10");
    expect(formatDate("2025-01-01")).toBe("Jan 1, 2025");
  });

  it("parseDateForDisplay still accepts full timestamps", () => {
    expect(parseDateForDisplay("2025-03-10T12:00:00Z").getTime()).toBe(Date.UTC(2025, 2, 10, 12));
  });
});

describe("addDays", () => {
  it("crosses month, year and leap-day boundaries", () => {
    expect(addDays("2025-01-31", 1)).toBe("2025-02-01");
    expect(addDays("2025-12-31", 1)).toBe("2026-01-01");
    expect(addDays("2024-02-28", 1)).toBe("2024-02-29");
    expect(addDays("2025-02-28", 1)).toBe("2025-03-01");
    expect(addDays("2025-03-01", -1)).toBe("2025-02-28");
    expect(addDays("2025-03-10", -7)).toBe("2025-03-03");
  });

  it("is DST-safe in America/Los_Angeles (spring forward 9 Mar 2025, fall back 2 Nov 2025)", () => {
    setTZ("America/Los_Angeles");
    expect(addDays("2025-03-08", 1)).toBe("2025-03-09");
    expect(addDays("2025-03-09", 1)).toBe("2025-03-10");
    expect(addDays("2025-11-01", 1)).toBe("2025-11-02");
    expect(addDays("2025-11-02", 1)).toBe("2025-11-03");
  });
});

describe("addMonthsClamped", () => {
  it("keeps month-end stable instead of overflowing", () => {
    expect(addMonthsClamped("2025-01-31", 1)).toBe("2025-02-28");
    expect(addMonthsClamped("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonthsClamped("2025-01-30", 1)).toBe("2025-02-28");
    expect(addMonthsClamped("2025-03-31", 1)).toBe("2025-04-30");
    expect(addMonthsClamped("2025-05-31", 1)).toBe("2025-06-30");
  });

  it("keeps ordinary days unchanged", () => {
    expect(addMonthsClamped("2025-01-15", 1)).toBe("2025-02-15");
    expect(addMonthsClamped("2025-12-15", 1)).toBe("2026-01-15");
  });

  it("supports multi-month and negative steps computed from the original day", () => {
    expect(addMonthsClamped("2025-01-31", 2)).toBe("2025-03-31");
    expect(addMonthsClamped("2025-01-31", 13)).toBe("2026-02-28");
    expect(addMonthsClamped("2025-03-31", -1)).toBe("2025-02-28");
    expect(addMonthsClamped("2025-01-15", -2)).toBe("2024-11-15");
    expect(addMonthsClamped("2025-01-15", 0)).toBe("2025-01-15");
  });

  it("uses anchorDay to recover the original day after a short month", () => {
    expect(addMonthsClamped("2025-02-28", 1)).toBe("2025-03-28");
    expect(addMonthsClamped("2025-02-28", 1, 31)).toBe("2025-03-31");
    expect(addMonthsClamped("2025-03-31", 1, 31)).toBe("2025-04-30");
  });
});

describe("addYearsClamped", () => {
  it("clamps Feb 29 to Feb 28 in non-leap years", () => {
    expect(addYearsClamped("2024-02-29", 1)).toBe("2025-02-28");
    expect(addYearsClamped("2024-02-29", 4)).toBe("2028-02-29");
    expect(addYearsClamped("2025-02-28", 1, 29)).toBe("2026-02-28");
    expect(addYearsClamped("2027-02-28", 1, 29)).toBe("2028-02-29");
  });

  it("keeps ordinary dates unchanged", () => {
    expect(addYearsClamped("2025-06-15", 1)).toBe("2026-06-15");
  });
});

describe("daysBetween", () => {
  it("counts calendar days, negative when earlier", () => {
    expect(daysBetween("2025-03-10", "2025-03-10")).toBe(0);
    expect(daysBetween("2025-03-10", "2025-03-11")).toBe(1);
    expect(daysBetween("2025-03-10", "2025-03-09")).toBe(-1);
    expect(daysBetween("2024-02-28", "2024-03-01")).toBe(2);
    expect(daysBetween("2025-02-28", "2025-03-01")).toBe(1);
    expect(daysBetween("2024-12-31", "2025-12-31")).toBe(365);
  });

  it("is not skewed by DST changes", () => {
    setTZ("America/Los_Angeles");
    expect(daysBetween("2025-03-08", "2025-03-10")).toBe(2);
    expect(daysBetween("2025-11-01", "2025-11-03")).toBe(2);
  });
});

describe("invalid-input policy", () => {
  const BAD = ["", "garbage", "2025-02-30", "2025-1-5", "05/01/2025", "2025-03-10T00:00:00Z"];

  it("toLocalDateString throws a RangeError for an Invalid Date", () => {
    expect(() => toLocalDateString(new Date(NaN))).toThrow(RangeError);
  });

  it.each(BAD)("arithmetic helpers return %j unchanged", (s) => {
    expect(addDays(s, 1)).toBe(s);
    expect(addMonthsClamped(s, 1)).toBe(s);
    expect(addYearsClamped(s, 1)).toBe(s);
  });

  it("daysBetween is NaN when either side is invalid", () => {
    expect(daysBetween("garbage", "2025-01-01")).toBeNaN();
    expect(daysBetween("2025-01-01", "2025-02-30")).toBeNaN();
  });
});

describe("isMonthKey / shiftMonthKey", () => {
  it("validates YYYY-MM", () => {
    expect(isMonthKey("2026-11")).toBe(true);
    expect(isMonthKey("2026-01")).toBe(true);
    expect(isMonthKey("2026-12")).toBe(true);
    for (const bad of ["", "2026-00", "2026-13", "2026-1", "26-11", "2026-11-01", " 2026-11"]) {
      expect(isMonthKey(bad)).toBe(false);
    }
  });

  it("shifts across year boundaries in both directions", () => {
    expect(shiftMonthKey("2026-01", -1)).toBe("2025-12");
    expect(shiftMonthKey("2025-12", 1)).toBe("2026-01");
    expect(shiftMonthKey("2026-03", -14)).toBe("2025-01");
    expect(shiftMonthKey("2026-03", 0)).toBe("2026-03");
    expect(shiftMonthKey("2026-03", 24)).toBe("2028-03");
  });

  it("returns an invalid key unchanged", () => {
    expect(shiftMonthKey("garbage", 1)).toBe("garbage");
    expect(shiftMonthKey("2026-13", 1)).toBe("2026-13");
  });

  it("is independent of the process timezone", () => {
    setTZ("Pacific/Kiritimati");
    expect(shiftMonthKey("2026-03", -1)).toBe("2026-02");
    setTZ("Pacific/Pago_Pago");
    expect(shiftMonthKey("2026-03", 1)).toBe("2026-04");
  });
});
