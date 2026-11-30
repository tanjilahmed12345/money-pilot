import { describe, expect, it } from "vitest";
import {
  buildUndoPayload,
  deletedMessage,
  isUndoableUuid,
  truncateLabel,
  undoLabel,
  type UndoKind,
} from "./undo-delete";

const UUID = "3b241101-e2bb-4255-8caf-4136c566a962";
const ctx = { index: 2 };

describe("isUndoableUuid", () => {
  it("accepts v4 and v5 ids, rejects legacy shapes", () => {
    expect(isUndoableUuid(UUID)).toBe(true);
    expect(isUndoableUuid("legacy-1")).toBe(false);
    expect(isUndoableUuid("3b241101-e2bb-0255-8caf-4136c566a962")).toBe(false); // version 0
    expect(isUndoableUuid(undefined)).toBe(false);
  });
});

describe("buildUndoPayload recreates identical writable fields", () => {
  const server = { userId: "u1", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" };

  it("transaction: same id and fields, extra server columns dropped, index kept", () => {
    const row = { id: UUID, title: "Lunch", amount: 12.5, type: "expense", category: "cat-food", date: "2026-03-10", notes: "x", ...server };
    const p = buildUndoPayload("transaction", row, ctx);
    expect(p).toEqual({
      kind: "transaction",
      index: 2,
      row: { id: UUID, title: "Lunch", amount: 12.5, type: "expense", category: "cat-food", date: "2026-03-10", notes: "x" },
    });
  });

  it("transaction: carries accountId / toAccountId when present, omits null ones", () => {
    const base = { id: UUID, title: "Move", amount: 5, type: "transfer", category: "cat-others", date: "2026-03-10", notes: "" };
    const withAcc = buildUndoPayload("transaction", { ...base, accountId: "a1", toAccountId: "a2" }, ctx);
    expect(withAcc?.row).toMatchObject({ accountId: "a1", toAccountId: "a2" });
    const nulls = buildUndoPayload("transaction", { ...base, accountId: null, toAccountId: null }, ctx);
    expect(nulls?.row).not.toHaveProperty("accountId");
  });

  it("every kind round-trips: building the payload from a payload row gives the same row", () => {
    const rows: Record<UndoKind, object> = {
      transaction: { id: UUID, title: "t", amount: 1, type: "income", category: "c", date: "2026-03-10", notes: "" },
      budget: { id: UUID, category: "overall", amount: 100, month: "2026-03" },
      goal: { id: UUID, name: "g", targetAmount: 100, savedAmount: 0, color: "#fff", icon: "G", deadline: "", category: null },
      recurring: {
        id: UUID, title: "r", amount: 9, type: "expense", category: "c", notes: "", frequency: "weekly",
        startDate: "2026-01-01", nextDueDate: "2026-01-08", paused: true, tag: "bill",
      },
      asset: { id: UUID, name: "a", amount: 0, type: "cash", icon: "A" },
      liability: { id: UUID, name: "l", amount: 1, type: "credit_card", icon: "L" },
      lendBorrow: { id: UUID, person: "Rahim", amount: 5, type: "borrowed", method: "cash", date: "2026-03-10", note: "n" },
      category: { id: "cat-pets", name: "Pets", color: "var(--primary)", icon: "P" },
    };
    for (const [kind, row] of Object.entries(rows) as [UndoKind, object][]) {
      const p = buildUndoPayload(kind, { ...row, ...server }, ctx);
      expect(p, kind).not.toBeNull();
      expect(p?.row, kind).toEqual(row);
      expect(p?.kind).toBe(kind);
    }
  });

  it("lend/borrow keeps the paired category", () => {
    const row = { id: UUID, person: "R", amount: 5, type: "lent", method: "cash", date: "2026-03-10", note: "" };
    const p = buildUndoPayload("lendBorrow", row, { index: 0, pairedCategory: "cat-food" });
    expect(p).toMatchObject({ kind: "lendBorrow", pairedCategory: "cat-food" });
  });

  it("does not alias the source row", () => {
    const row = { id: UUID, name: "a", amount: 1, type: "cash", icon: "A" };
    const p = buildUndoPayload("asset", row, ctx);
    expect(p?.row).not.toBe(row);
  });
});

describe("buildUndoPayload returns null when the create endpoint would refuse the row", () => {
  const ok = { id: UUID, title: "t", amount: 1, type: "expense", category: "c", date: "2026-03-10", notes: "" };

  it.each([
    ["non-UUID id", { id: "legacy" }],
    ["zero amount", { amount: 0 }],
    ["negative amount", { amount: -3 }],
    ["NaN amount", { amount: Number.NaN }],
    ["empty title", { title: "  " }],
    ["unknown type", { type: "refund" }],
    ["bad date", { date: "2026-02-30" }],
    ["title over 200 chars", { title: "x".repeat(201) }],
  ])("transaction with %s", (_name, patch) => {
    expect(buildUndoPayload("transaction", { ...ok, ...patch }, ctx)).toBeNull();
  });

  it("category with an id the server regex rejects", () => {
    expect(buildUndoPayload("category", { id: "Cat_Pets", name: "P", color: "#fff", icon: "P" }, ctx)).toBeNull();
  });

  it("goal with a colour the server rejects", () => {
    const g = { id: UUID, name: "g", targetAmount: 1, savedAmount: 0, color: "red", icon: "G", deadline: "" };
    expect(buildUndoPayload("goal", g, ctx)).toBeNull();
  });

  it("budget with a bad month", () => {
    expect(buildUndoPayload("budget", { id: UUID, category: "c", amount: 1, month: "2026-13" }, ctx)).toBeNull();
  });

  it("lend/borrow with an empty method", () => {
    const row = { id: UUID, person: "R", amount: 5, type: "lent", method: "", date: "2026-03-10", note: "" };
    expect(buildUndoPayload("lendBorrow", row, ctx)).toBeNull();
  });
});

describe("labels", () => {
  it("truncates long names with an ellipsis and collapses whitespace", () => {
    expect(truncateLabel("a  b\n c")).toBe("a b c");
    const long = truncateLabel("x".repeat(100));
    expect(Array.from(long)).toHaveLength(40);
    expect(long.endsWith("…")).toBe(true);
  });

  it("builds 'Deleted <name>' for each kind", () => {
    const tx = buildUndoPayload("transaction", { id: UUID, title: "Lunch", amount: 1, type: "expense", category: "c", date: "2026-03-10", notes: "" }, ctx)!;
    expect(deletedMessage(tx)).toBe("Deleted Lunch");
    const b = buildUndoPayload("budget", { id: UUID, category: "c", amount: 1, month: "2026-03" }, ctx)!;
    expect(deletedMessage(b, "Food")).toBe("Deleted Food budget");
    expect(undoLabel(b)).toBe("budget");
    const lb = buildUndoPayload("lendBorrow", { id: UUID, person: "Rahim", amount: 1, type: "borrowed", method: "cash", date: "2026-03-10", note: "" }, ctx)!;
    expect(deletedMessage(lb)).toBe("Deleted borrowing from Rahim");
  });
});
