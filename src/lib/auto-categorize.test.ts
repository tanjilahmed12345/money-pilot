import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Papa.parse(File) needs FileReader, which Node lacks (same shim as csv-import.test.ts).
vi.mock("papaparse", async () => {
  const actual = (await vi.importActual("papaparse")) as { default: typeof import("papaparse") };
  const real = actual.default;
  return {
    default: {
      ...real,
      parse: (input: File, config: Record<string, unknown>) => {
        input.text().then((text) => real.parse(text, config as never));
      },
    },
  };
});

import type { Category } from "@/types";
import { aiCategorize, isAiCategorizeBlocked, resetAiCategorizeState } from "./auto-categorize";
import { parseCsv } from "./csv-import";

const CATS = [
  { id: "cat-food", name: "Food" },
  { id: "cat-others", name: "Others" },
] as Category[];

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

const fetchMock = vi.fn();

beforeEach(() => {
  resetAiCategorizeState();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("aiCategorize", () => {
  it("returns the suggested id", async () => {
    fetchMock.mockResolvedValue(json({ categoryId: "cat-food" }));
    expect(await aiCategorize("Starbucks", CATS)).toBe("cat-food");
  });

  it("ignores an id the user does not have", async () => {
    fetchMock.mockResolvedValue(json({ categoryId: "cat-invented" }));
    expect(await aiCategorize("Starbucks", CATS)).toBeNull();
  });

  it("falls back to null on 429, does not throw, and stops calling the API until Retry-After passes", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(json({ error: "limit" }, { status: 429, headers: { "Retry-After": "120" } }));

    expect(await aiCategorize("Shop A", CATS)).toBeNull();
    expect(isAiCategorizeBlocked()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Backing off: no further requests for other merchants.
    expect(await aiCategorize("Shop B", CATS)).toBeNull();
    expect(await aiCategorize("Shop C", CATS)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After the cooldown the client tries again.
    vi.advanceTimersByTime(121_000);
    expect(isAiCategorizeBlocked()).toBe(false);
    fetchMock.mockResolvedValue(json({ categoryId: "cat-food" }));
    expect(await aiCategorize("Shop D", CATS)).toBe("cat-food");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses a default cooldown on 429 without a usable Retry-After", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(json({}, { status: 429, headers: { "Retry-After": "soon" } }));
    await aiCategorize("Shop A", CATS);
    vi.advanceTimersByTime(59_000);
    expect(isAiCategorizeBlocked()).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(isAiCategorizeBlocked()).toBe(false);
  });

  it("backs off briefly after 503 (AI unavailable)", async () => {
    fetchMock.mockResolvedValue(json({ error: "AI features are unavailable right now" }, { status: 503 }));
    expect(await aiCategorize("Shop A", CATS)).toBeNull();
    expect(await aiCategorize("Shop B", CATS)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([401, 500, 502, 504])("backs off for 60 s after %i and does not cache the failure", async (status) => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(json({ error: "x" }, { status }));
    expect(await aiCategorize("Shop A", CATS)).toBeNull();
    expect(isAiCategorizeBlocked()).toBe(true);
    expect(await aiCategorize("Shop B", CATS)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(59_000);
    expect(isAiCategorizeBlocked()).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(isAiCategorizeBlocked()).toBe(false);

    // The same merchant asks again (the failure was not cached as "no match") and can succeed.
    fetchMock.mockResolvedValue(json({ categoryId: "cat-food" }));
    expect(await aiCategorize("Shop A", CATS)).toBe("cat-food");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not back off after other client errors such as 400, and does not cache them", async () => {
    fetchMock.mockResolvedValue(json({ error: "bad" }, { status: 400 }));
    expect(await aiCategorize("Shop A", CATS)).toBeNull();
    expect(isAiCategorizeBlocked()).toBe(false);
    expect(await aiCategorize("Shop A", CATS)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns null on a network error or malformed JSON", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("network"));
    expect(await aiCategorize("Shop A", CATS)).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response("not json", { status: 200 }));
    expect(await aiCategorize("Shop B", CATS)).toBeNull();
  });

  it("caches answers so a retyped merchant costs no quota", async () => {
    fetchMock.mockResolvedValue(json({ categoryId: "cat-food" }));
    await aiCategorize("Starbucks", CATS);
    await aiCategorize("  starbucks ", CATS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("CSV import degrades without the AI", () => {
  it("uses keyword rules, else 'others', and never calls the AI route (even while it is rate limited)", async () => {
    fetchMock.mockResolvedValue(json({}, { status: 429 }));
    const cats = [{ id: "cat-food", name: "Food" }, { id: "cat-others", name: "Others" }] as Category[];
    const file = new File(["Date,Description,Amount\n2025-03-01,Pizza place,-9\n2025-03-02,Zzyzx Ltd,-5\n"], "t.csv", {
      type: "text/csv",
    });
    const rows = await parseCsv(file, cats, []);
    expect(rows.map((r) => r.categoryId)).toEqual(["cat-food", "cat-others"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
