import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  pairedIdSet,
  pairedTransactionFields,
  pairedTransactionId,
  pairedTransactionPatch,
  selectLegacyPair,
  type LendBorrowFields,
} from "./lend-borrow-pair";
import { isLendBorrowTransaction, LEND_BORROW_NOTE_MARKER } from "@/utils";

const lb: LendBorrowFields = { person: "Rahim", amount: 500, type: "lent", method: "bKash", date: "2026-03-10", note: "" };
const tx = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: "Lent to Rahim",
  amount: 500,
  type: "expense",
  date: "2026-03-10",
  notes: "bKash (Lend & Borrow)",
  ...over,
});

describe("pairedTransactionId", () => {
  it("is a stable, valid UUID derived only from the lend/borrow id", () => {
    const id = "3b241101-e2bb-4255-8caf-4136c566a962";
    expect(pairedTransactionId(id)).toBe(pairedTransactionId(id));
    expect(pairedTransactionId(id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(pairedTransactionId(id)).not.toBe(id);
  });

  it("matches the documented sha256('lend-borrow-pair:' + id) layout (pinned vector)", () => {
    const id = "3b241101-e2bb-4255-8caf-4136c566a962";
    const b = createHash("sha256").update("lend-borrow-pair:" + id).digest().subarray(0, 16);
    b[6] = (b[6] & 0x0f) | 0x50;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString("hex");
    expect(pairedTransactionId(id)).toBe(`${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`);
    // Ids are stored in the database; the derivation must never change silently.
    expect(pairedTransactionId(id)).toBe("38b762d8-31d0-544f-8c9c-9481eb7357f3");
  });

  it("differs for different entries (no collisions in 2000 random ids)", () => {
    const seen = new Set(Array.from({ length: 2000 }, () => pairedTransactionId(randomUUID())));
    expect(seen.size).toBe(2000);
  });
});

describe("pairedTransactionFields (same mapping the page used before T22)", () => {
  it("lent is an expense titled 'Lent to', notes carry method, note and the marker", () => {
    expect(pairedTransactionFields({ ...lb, note: "rent" }, "cat-others")).toEqual({
      title: "Lent to Rahim",
      amount: 500,
      type: "expense",
      category: "cat-others",
      date: "2026-03-10",
      notes: "bKash · rent (Lend & Borrow)",
    });
  });
  it("borrowed is income titled 'Borrowed from'; empty note leaves no separator", () => {
    expect(pairedTransactionFields({ ...lb, type: "borrowed" }, "c")).toMatchObject({
      title: "Borrowed from Rahim",
      type: "income",
      notes: "bKash (Lend & Borrow)",
    });
  });
});

describe("pairedTransactionPatch", () => {
  it("only includes fields whose source changed", () => {
    expect(pairedTransactionPatch(lb, { amount: 700 })).toEqual({ amount: 700 });
    expect(pairedTransactionPatch(lb, { date: "2026-04-01" })).toEqual({ date: "2026-04-01" });
    expect(pairedTransactionPatch(lb, { person: "Karim" })).toEqual({ title: "Lent to Karim" });
    expect(pairedTransactionPatch(lb, { note: "x" })).toEqual({ notes: "bKash · x (Lend & Borrow)" });
    expect(pairedTransactionPatch(lb, { method: "Cash" })).toEqual({ notes: "Cash (Lend & Borrow)" });
    expect(pairedTransactionPatch(lb, { category: "c1" })).toEqual({ category: "c1" });
    expect(pairedTransactionPatch(lb, {})).toEqual({});
  });
  it("type change flips income/expense and the title; undefined values are ignored", () => {
    expect(pairedTransactionPatch(lb, { type: "borrowed", amount: undefined })).toEqual({
      title: "Borrowed from Rahim",
      type: "income",
    });
  });
});

describe("selectLegacyPair", () => {
  it("returns the single matching transaction", () => {
    expect(selectLegacyPair([tx("a"), tx("b", { amount: 1 })], { id: "lb1", ...lb }, [])?.id).toBe("a");
  });
  it("returns null when none match (edited, deleted, or the marker is gone)", () => {
    expect(selectLegacyPair([tx("a", { notes: "no marker" })], { id: "lb1", ...lb }, [])).toBeNull();
    expect(selectLegacyPair([tx("a", { type: "income" })], { id: "lb1", ...lb }, [])).toBeNull();
    expect(selectLegacyPair([tx("a", { title: "Lent to Karim" })], { id: "lb1", ...lb }, [])).toBeNull();
    expect(selectLegacyPair([tx("a", { date: "2026-03-11" })], { id: "lb1", ...lb }, [])).toBeNull();
    expect(selectLegacyPair([], { id: "lb1", ...lb }, [])).toBeNull();
  });
  it("returns null when two look-alikes match (ambiguous)", () => {
    expect(selectLegacyPair([tx("a"), tx("b")], { id: "lb1", ...lb }, [])).toBeNull();
  });
  it("ignores transactions that are the deterministic pair of another entry", () => {
    const claimed = tx(pairedTransactionId("lb2"));
    expect(selectLegacyPair([tx("legacy"), claimed], { id: "lb1", ...lb }, ["lb2"])?.id).toBe("legacy");
    expect(selectLegacyPair([claimed], { id: "lb1", ...lb }, ["lb2"])).toBeNull();
  });
});

describe("isLendBorrowTransaction", () => {
  it("recognises the notes marker (primary detector, unchanged)", () => {
    expect(isLendBorrowTransaction({ notes: `x ${LEND_BORROW_NOTE_MARKER}` })).toBe(true);
    expect(isLendBorrowTransaction({ notes: "plain" })).toBe(false);
  });
  it("also recognises a deterministic pairing when the marker was edited away", () => {
    const ids = pairedIdSet([{ id: "lb1" }]);
    expect(isLendBorrowTransaction({ id: pairedTransactionId("lb1"), notes: "edited" }, ids)).toBe(true);
    expect(isLendBorrowTransaction({ id: "other", notes: "edited" }, ids)).toBe(false);
    expect(isLendBorrowTransaction({ id: pairedTransactionId("lb1"), notes: "edited" })).toBe(false);
  });
});
