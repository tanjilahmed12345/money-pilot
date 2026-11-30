import { describe, expect, it } from "vitest";
import type { Transaction } from "@/types";
import {
  MAX_TRANSACTION_RESULTS,
  normalizeSearchText,
  searchTransactions,
  transactionSearchHref,
} from "./transaction-search";

function tx(id: string, title: string, over: Partial<Transaction> = {}): Transaction {
  return { id, title, amount: 100, type: "expense", category: "c", date: "2026-12-01", notes: "", ...over };
}

describe("normalizeSearchText", () => {
  it("lower-cases and strips diacritics", () => {
    expect(normalizeSearchText("Café Crème")).toBe("cafe creme");
    expect(normalizeSearchText("ÅNGSTRÖM")).toBe("angstrom");
  });
});

describe("searchTransactions", () => {
  it("matches titles case-insensitively", () => {
    const out = searchTransactions([tx("1", "Grocery Shopping"), tx("2", "Rent")], "GROCERY");
    expect(out.map((t) => t.id)).toEqual(["1"]);
  });

  it("matches notes too", () => {
    const out = searchTransactions([tx("1", "Transfer", { notes: "Birthday gift for Sara" }), tx("2", "Rent")], "birthday");
    expect(out.map((t) => t.id)).toEqual(["1"]);
  });

  it("is diacritic-insensitive in both directions", () => {
    const list = [tx("1", "Café Nero"), tx("2", "Cafe Bar"), tx("3", "Tea")];
    expect(searchTransactions(list, "cafe").map((t) => t.id).sort()).toEqual(["1", "2"]);
    expect(searchTransactions(list, "café").map((t) => t.id).sort()).toEqual(["1", "2"]);
  });

  it("returns nothing for a blank or whitespace query", () => {
    const list = [tx("1", "Rent")];
    expect(searchTransactions(list, "")).toEqual([]);
    expect(searchTransactions(list, "   ")).toEqual([]);
  });

  it("returns nothing when nothing matches", () => {
    expect(searchTransactions([tx("1", "Rent")], "zzz")).toEqual([]);
  });

  it("trims the query", () => {
    expect(searchTransactions([tx("1", "Rent")], "  rent ")).toHaveLength(1);
  });

  it("caps at 8 results, newest first", () => {
    const list = Array.from({ length: 12 }, (_, i) =>
      tx(`t${i}`, "Lunch", { date: `2026-11-${String(i + 1).padStart(2, "0")}` })
    );
    const out = searchTransactions(list, "lunch");
    expect(out).toHaveLength(MAX_TRANSACTION_RESULTS);
    expect(out[0].id).toBe("t11");
    expect(out[7].id).toBe("t4");
  });

  it("ranks title matches above notes-only matches even when the notes match is newer", () => {
    const list = [
      tx("notes-new", "Misc", { notes: "pizza night", date: "2026-12-05" }),
      tx("title-old", "Pizza", { date: "2026-01-01" }),
    ];
    expect(searchTransactions(list, "pizza").map((t) => t.id)).toEqual(["title-old", "notes-new"]);
  });

  it("tolerates a missing notes field from old rows", () => {
    const row = { ...tx("1", "Rent") } as Partial<Transaction>;
    delete row.notes;
    expect(searchTransactions([row as Transaction], "rent")).toHaveLength(1);
  });

  it("does not treat regex characters specially", () => {
    const list = [tx("1", "Fee (monthly)"), tx("2", "Rent")];
    expect(searchTransactions(list, "(monthly").map((t) => t.id)).toEqual(["1"]);
    expect(searchTransactions(list, ".*")).toEqual([]);
  });
});

describe("transactionSearchHref", () => {
  it("builds a /transactions URL with the existing search= filter", () => {
    expect(transactionSearchHref({ title: "Lunch" })).toBe("/transactions?search=Lunch");
  });

  it("encodes characters that would break the URL or the hash split", () => {
    const href = transactionSearchHref({ title: "A&B #1 100%" });
    expect(href).not.toContain("#");
    const params = new URL(href, "http://x").searchParams;
    expect(params.get("search")).toBe("A&B #1 100%");
    expect([...params.keys()]).toEqual(["search"]);
  });
});
