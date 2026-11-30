/**
 * Pure helpers for "delete now, Undo for a few seconds" (T30). No store, React or server imports.
 *
 * Undo re-creates the row with the SAME id and fields through the normal create endpoint, so the
 * payload must pass that endpoint's validation. `buildUndoPayload` therefore keeps only the
 * writable fields of each model and returns null when the row could not be re-created (legacy id
 * that is not a UUID, amount the server would reject, ...). The caller then falls back to a
 * confirm dialog, so a delete that cannot be undone is never silent.
 */
import type {
  Asset,
  Budget,
  Category,
  LendBorrowTransaction,
  Liability,
  RecurringTransaction,
  SavingsGoal,
  Transaction,
} from "@/types";
import { LIMITS, isRealDate } from "@/lib/validation-rules";

/** How long the "Deleted <name>" toast (with its Undo button) stays up. */
export const UNDO_TOAST_MS = 6000;

export type UndoKind =
  | "transaction"
  | "budget"
  | "goal"
  | "recurring"
  | "asset"
  | "liability"
  | "lendBorrow"
  | "category";

/** What Undo needs: the row as it was, where it sat in its list, and (lend/borrow) its pair's category. */
export type UndoPayload =
  | { kind: "transaction"; row: Transaction; index: number }
  | { kind: "budget"; row: Budget; index: number }
  | { kind: "goal"; row: SavingsGoal; index: number }
  | { kind: "recurring"; row: RecurringTransaction; index: number }
  | { kind: "asset"; row: Asset; index: number }
  | { kind: "liability"; row: Liability; index: number }
  | { kind: "lendBorrow"; row: LendBorrowTransaction; index: number; pairedCategory?: string }
  | { kind: "category"; row: Category; index: number };

export interface UndoContext {
  /** Position of the row in its list before it was removed. */
  index: number;
  /** Category of the paired transaction of a lend/borrow entry, when it has one. */
  pairedCategory?: string;
}

// Same shapes the create schemas accept (src/lib/validation.ts). Kept here, not imported, because
// validation.ts pulls in the Prisma client and this file must stay safe for the browser bundle.
// Server UUID rule: RFC 4122 version 1-8 with a valid variant (zod's `uuid()`).
const UUID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/i;
const CATEGORY_ID_RE = /^[a-z0-9-]{1,64}$/;
const COLOR_RE = /^(#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|var\(--[a-z0-9-]{1,40}\))$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const TX_TYPES = ["income", "expense", "transfer"];
const FREQUENCIES = ["daily", "weekly", "monthly", "yearly"];
const RECURRING_TAGS = ["subscription", "bill", "income", "other"];
const ASSET_TYPES = ["bank", "investment", "property", "cash", "other"];
const LIABILITY_TYPES = ["loan", "credit_card", "mortgage", "other"];
const LEND_BORROW_TYPES = ["lent", "borrowed"];

export const isUndoableUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim().length >= 1 && v.trim().length <= max;
const isOptionalText = (v: unknown, max: number) => v === undefined || v === null || (typeof v === "string" && v.trim().length <= max);
const isPositive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0.005 && v <= LIMITS.maxAmount;
const isNonNegative = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= LIMITS.maxAmount;
const oneOf = (v: unknown, list: string[]): v is string => typeof v === "string" && list.includes(v);
const isDate = (v: unknown): v is string => typeof v === "string" && isRealDate(v);

type Row = Record<string, unknown>;

/** Copy `keys` of `row`, skipping undefined (JSON would drop them anyway). */
function pick(row: Row, keys: string[]): Row {
  const out: Row = {};
  for (const k of keys) if (row[k] !== undefined) out[k] = row[k];
  return out;
}

/** accountId / toAccountId (T40) ride along when a row has them; absent for rows from before accounts. */
function withAccountFields(row: Row, out: Row): Row {
  for (const k of ["accountId", "toAccountId"]) {
    if (typeof row[k] === "string") out[k] = row[k];
  }
  return out;
}

/**
 * The payload that re-creates `row` exactly (same id, same writable fields), or null when the
 * create endpoint would refuse it. The returned row is a copy holding ONLY writable fields, so
 * extra server columns (userId, createdAt, ...) can never reach a strict create schema.
 */
export function buildUndoPayload(kind: UndoKind, source: object, ctx: UndoContext): UndoPayload | null {
  const r = source as Row;
  const { index } = ctx;
  switch (kind) {
    case "transaction": {
      if (!isUndoableUuid(r.id) || !isText(r.title, LIMITS.title) || !isPositive(r.amount)) return null;
      if (!oneOf(r.type, TX_TYPES) || !isText(r.category, LIMITS.categoryRef) || !isDate(r.date)) return null;
      if (!isOptionalText(r.notes, LIMITS.notes)) return null;
      const row = withAccountFields(r, pick(r, ["id", "title", "amount", "type", "category", "date", "notes"]));
      return { kind, row: row as unknown as Transaction, index };
    }
    case "budget": {
      if (!isUndoableUuid(r.id) || !isText(r.category, LIMITS.categoryRef) || !isPositive(r.amount)) return null;
      if (typeof r.month !== "string" || !MONTH_RE.test(r.month)) return null;
      return { kind, row: pick(r, ["id", "category", "amount", "month"]) as unknown as Budget, index };
    }
    case "goal": {
      if (!isUndoableUuid(r.id) || !isText(r.name, LIMITS.name) || !isPositive(r.targetAmount)) return null;
      if (!isNonNegative(r.savedAmount) || typeof r.color !== "string" || !COLOR_RE.test(r.color.trim())) return null;
      if (!isText(r.icon, LIMITS.icon)) return null;
      if (!(r.deadline === "" || isDate(r.deadline))) return null;
      if (!(r.category === undefined || r.category === null || isText(r.category, LIMITS.categoryRef))) return null;
      const row = pick(r, ["id", "name", "targetAmount", "savedAmount", "color", "icon", "deadline", "category"]);
      return { kind, row: row as unknown as SavingsGoal, index };
    }
    case "recurring": {
      if (!isUndoableUuid(r.id) || !isText(r.title, LIMITS.title) || !isPositive(r.amount)) return null;
      if (!oneOf(r.type, TX_TYPES) || !isText(r.category, LIMITS.categoryRef) || !oneOf(r.frequency, FREQUENCIES)) return null;
      if (!isOptionalText(r.notes, LIMITS.notes)) return null;
      for (const k of ["startDate", "nextDueDate"]) {
        const v = r[k];
        if (!(v === undefined || v === null || v === "" || isDate(v))) return null;
      }
      if (!(r.paused === undefined || typeof r.paused === "boolean")) return null;
      if (!(r.tag === undefined || r.tag === null || oneOf(r.tag, RECURRING_TAGS))) return null;
      const row = withAccountFields(
        r,
        pick(r, ["id", "title", "amount", "type", "category", "notes", "frequency", "startDate", "nextDueDate", "paused", "tag"])
      );
      return { kind, row: row as unknown as RecurringTransaction, index };
    }
    case "asset": {
      if (!isUndoableUuid(r.id) || !isText(r.name, LIMITS.name) || !isNonNegative(r.amount)) return null;
      if (!oneOf(r.type, ASSET_TYPES) || !isText(r.icon, LIMITS.icon)) return null;
      return { kind, row: pick(r, ["id", "name", "amount", "type", "icon"]) as unknown as Asset, index };
    }
    case "liability": {
      if (!isUndoableUuid(r.id) || !isText(r.name, LIMITS.name) || !isNonNegative(r.amount)) return null;
      if (!oneOf(r.type, LIABILITY_TYPES) || !isText(r.icon, LIMITS.icon)) return null;
      return { kind, row: pick(r, ["id", "name", "amount", "type", "icon"]) as unknown as Liability, index };
    }
    case "lendBorrow": {
      if (!isUndoableUuid(r.id) || !isText(r.person, LIMITS.person) || !isPositive(r.amount)) return null;
      if (!oneOf(r.type, LEND_BORROW_TYPES) || !isText(r.method, LIMITS.method) || !isDate(r.date)) return null;
      if (!isOptionalText(r.note, LIMITS.notes)) return null;
      if (ctx.pairedCategory !== undefined && !isText(ctx.pairedCategory, LIMITS.categoryRef)) return null;
      const row = pick(r, ["id", "person", "amount", "type", "method", "date", "note"]);
      return { kind, row: row as unknown as LendBorrowTransaction, index, pairedCategory: ctx.pairedCategory };
    }
    case "category": {
      if (typeof r.id !== "string" || !CATEGORY_ID_RE.test(r.id) || !isText(r.name, LIMITS.name)) return null;
      if (typeof r.color !== "string" || !COLOR_RE.test(r.color.trim()) || !isText(r.icon, LIMITS.icon)) return null;
      return { kind, row: pick(r, ["id", "name", "color", "icon"]) as unknown as Category, index };
    }
  }
}

const MAX_LABEL = 40;

/** Shorten a user-supplied name for a toast (whitespace collapsed, ellipsis after 40 characters). */
export function truncateLabel(name: string, max = MAX_LABEL): string {
  const clean = name.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : clean;
}

/** Human name of the deleted row for the toast. `categoryName` is only used for budgets. */
export function undoLabel(payload: UndoPayload, categoryName?: string): string {
  switch (payload.kind) {
    case "transaction":
    case "recurring":
      return payload.row.title;
    case "budget":
      return categoryName ? `${categoryName} budget` : "budget";
    case "goal":
    case "asset":
    case "liability":
    case "category":
      return payload.row.name;
    case "lendBorrow":
      return `${payload.row.type === "lent" ? "loan to" : "borrowing from"} ${payload.row.person}`;
  }
}

/** "Deleted <name>" toast text. */
export function deletedMessage(payload: UndoPayload, categoryName?: string): string {
  return `Deleted ${truncateLabel(undoLabel(payload, categoryName))}`;
}
