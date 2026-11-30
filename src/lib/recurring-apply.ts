import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { addDays, isDateOnly } from "@/utils/dates";
import { advanceDueDate, calcNextDueDate } from "@/lib/recurring";

type Frequency = "daily" | "weekly" | "monthly" | "yearly";

/** Most occurrences one apply call creates per item; the rest is reported as truncated. */
export const MAX_CATCH_UP = 24;

// ─── Pure helpers ──────────────────────────────────────────

/**
 * True when `date` ("YYYY-MM-DD") is within one day of the server's UTC date. Client
 * timezones run from UTC-12 to UTC+14, so a client's local date is never further away.
 */
export function isPlausibleClientDate(date: string, now: Date = new Date()): boolean {
  if (!isDateOnly(date)) return false;
  const [y, m, d] = date.split("-").map(Number);
  const dateDay = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
  const nowDay = Math.floor(now.getTime() / 86_400_000);
  return Math.abs(dateDay - nowDay) <= 1;
}

/**
 * Deterministic UUID (version 5 layout, sha256 based) for one occurrence of a recurring
 * item. The same (user, recurring item, due date) always yields the same transaction id,
 * so inserting it twice (retry, second tab, concurrent call) hits the primary key.
 */
export function occurrenceId(userId: string, recurringId: string, occurrenceDate: string): string {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["moneypilot:recurring-occurrence:v1", userId, recurringId, occurrenceDate]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface RecurringLike {
  frequency: Frequency;
  startDate: string | null;
  nextDueDate: string | null;
}

/**
 * The due date the item is waiting on. A stored `nextDueDate` wins; a missing or malformed
 * one is recomputed from `startDate` as the first occurrence on or after `today` (what the
 * client has always done), so an item with no history never back-fills old periods.
 */
export function resolveDueDate(item: RecurringLike, today: string): string {
  if (item.nextDueDate && isDateOnly(item.nextDueDate)) return item.nextDueDate;
  return calcNextDueDate(item.frequency, item.startDate ?? undefined, today);
}

export interface CatchUpPlan {
  /** Due dates on or before `today`, oldest first, at most `cap`. */
  occurrences: string[];
  /** The due date to store afterwards (first one not applied). */
  nextDueDate: string;
  /** True when more occurrences on or before `today` remain after the cap. */
  truncated: boolean;
}

/**
 * Every occurrence of `item` that is due on or before `today`, oldest first, stepping with
 * the series' start date as the day-of-month anchor (31st stays the 31st after February).
 */
export function enumerateOccurrences(item: RecurringLike, today: string, cap: number = MAX_CATCH_UP): CatchUpPlan {
  const anchor = item.startDate ?? undefined;
  let due = resolveDueDate(item, today);
  const occurrences: string[] = [];
  while (due <= today && occurrences.length < cap) {
    occurrences.push(due);
    let next = advanceDueDate(item.frequency, due, anchor);
    // advanceDueDate returns its input for an unparseable date; never loop on that.
    if (next <= due) next = addDays(due, 1);
    due = next;
  }
  return { occurrences, nextDueDate: due, truncated: due <= today };
}

// ─── Database part ─────────────────────────────────────────

export interface ApplyRequest {
  userId: string;
  today: string;
  forceId?: string;
  /** With forceId: only apply when the item is still waiting on this due date. */
  dueDate?: string;
}

interface Planned {
  id: string;
  occurrences: { id: string; due: string; date: string }[];
  nextDueDate: string;
  oldNextDueDate: string | null;
  truncated: boolean;
}

/**
 * A planned occurrence id turned out to belong to another user's row only AFTER the up-front
 * check (a client-chosen id on /api/transactions squatted it in between). Defensive: the
 * normal squat case is handled before claiming by `findSquattedIds`, which skips the item.
 */
export class OccurrenceIdTakenError extends Error {
  constructor() {
    super("Recurring occurrence id is already used by another account");
    this.name = "OccurrenceIdTakenError";
  }
}

/**
 * Ids among `ids` that exist and belong to ANOTHER user. Deliberately not filtered by userId:
 * the primary key is global, so a row anywhere blocks the insert. This user's own rows are not
 * squatted (an earlier apply, then the due date was edited back: `skipDuplicates` handles it).
 */
async function findSquattedIds(tx: Prisma.TransactionClient, userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const taken = await tx.transaction.findMany({ where: { id: { in: ids } }, select: { id: true, userId: true } });
  return new Set(taken.filter((r) => r.userId !== userId).map((r) => r.id));
}

/**
 * `createMany` with `skipDuplicates` inserted fewer rows than planned. Normally that means this
 * user's own row for the occurrence already exists (fine). If a missing id is NOT one of this
 * user's rows, someone took it after `findSquattedIds` ran (a race). Silently advancing
 * nextDueDate would lose that occurrence for good, so throw: the caller's transaction rolls
 * back and the route answers 500. The next call detects the squat up front and skips only that
 * item. Only the item ids and counts are logged.
 */
async function assertSkippedRowsAreMine(
  tx: Prisma.TransactionClient,
  userId: string,
  txRows: Prisma.TransactionCreateManyInput[],
  planned: Planned[]
) {
  const ids = txRows.map((r) => r.id as string);
  const mine = await tx.transaction.findMany({ where: { userId, id: { in: ids } }, select: { id: true } });
  const have = new Set(mine.map((r) => r.id));
  const missing = new Set(ids.filter((id) => !have.has(id)));
  if (missing.size === 0) return;
  const items = planned
    .filter((p) => p.occurrences.some((o) => missing.has(o.id)))
    .map((p) => p.id);
  console.error("[recurring.apply] occurrence ids taken by another account; rolling back", {
    items,
    missing: missing.size,
  });
  throw new OccurrenceIdTakenError();
}

/**
 * Apply recurring transactions for one user inside the caller's database transaction.
 *
 * Per item the "claim" comes first: `updateMany where { id, userId, paused: false,
 * nextDueDate: <value we read> }` is an optimistic lock. Of two concurrent calls only one
 * sees count 1 (the other blocks on the row, then re-checks the condition and gets 0), so
 * the due date advances once. Transactions are then inserted with deterministic ids and
 * `skipDuplicates`, so a replayed occurrence can never be inserted twice either. Claim and
 * insert share the caller's transaction: both happen or neither does.
 *
 * Squatted ids: before anything is claimed, every planned occurrence id is looked up (no userId
 * filter). An item with an occurrence id that belongs to another user's row is skipped as a
 * whole: not claimed (its due date stays), no rows inserted, logged (item id and count only)
 * and returned in `skipped`. All other items apply normally.
 *
 * Returns null when `forceId` does not belong to the user.
 */
export async function applyRecurring(tx: Prisma.TransactionClient, req: ApplyRequest) {
  const { userId, today, forceId, dueDate } = req;

  const items = await tx.recurringTransaction.findMany({
    where: forceId ? { userId, id: forceId } : { userId, paused: false },
    orderBy: { createdAt: "asc" },
  });
  if (forceId && items.length === 0) return null;

  const candidates: { item: (typeof items)[number]; plan: Planned }[] = [];
  for (const item of items) {
    if (item.paused) continue;
    const like: RecurringLike = { frequency: item.frequency, startDate: item.startDate, nextDueDate: item.nextDueDate };

    let plan: Planned;
    if (forceId) {
      const due = resolveDueDate(like, today);
      if (dueDate !== undefined && dueDate !== due) continue; // stale or repeated click
      plan = {
        id: item.id,
        // One occurrence, booked today even when it is early.
        occurrences: [{ id: occurrenceId(userId, item.id, due), due, date: today }],
        nextDueDate: advanceDueDate(item.frequency, due, item.startDate ?? undefined),
        oldNextDueDate: item.nextDueDate,
        truncated: false,
      };
    } else {
      const found = enumerateOccurrences(like, today);
      if (found.occurrences.length === 0) continue;
      plan = {
        id: item.id,
        occurrences: found.occurrences.map((due) => ({ id: occurrenceId(userId, item.id, due), due, date: due })),
        nextDueDate: found.nextDueDate,
        oldNextDueDate: item.nextDueDate,
        truncated: found.truncated,
      };
    }
    candidates.push({ item, plan });
  }

  // Detect taken ids BEFORE claiming anything, so a squatted item can be left out whole.
  const squatted = await findSquattedIds(
    tx,
    userId,
    candidates.flatMap((c) => c.plan.occurrences.map((o) => o.id))
  );

  const planned: Planned[] = [];
  const txRows: Prisma.TransactionCreateManyInput[] = [];
  let applied = 0;
  const truncated: string[] = [];
  const skipped: string[] = [];

  for (const { item, plan } of candidates) {
    const blocked = plan.occurrences.filter((o) => squatted.has(o.id)).length;
    if (blocked > 0) {
      console.error("[recurring.apply] occurrence ids taken by another account; item skipped", {
        item: item.id,
        count: blocked,
      });
      skipped.push(item.id);
      continue;
    }
    planned.push(plan);

    const claim = await tx.recurringTransaction.updateMany({
      where: { id: item.id, userId, paused: false, nextDueDate: plan.oldNextDueDate },
      data: { nextDueDate: plan.nextDueDate },
    });
    if (claim.count === 0) continue; // another call got there first; it inserts the rows

    const suffix = forceId ? "(recurring)" : "(auto-recurring)";
    const fallback = forceId ? "Recurring transaction" : "Auto-recurring transaction";
    for (const o of plan.occurrences) {
      txRows.push({
        id: o.id,
        userId,
        title: item.title,
        amount: item.amount,
        type: item.type,
        category: item.category,
        date: o.date,
        notes: item.notes ? `${item.notes} ${suffix}` : fallback,
      });
    }
    if (plan.truncated) truncated.push(item.id);
  }

  if (txRows.length > 0) {
    const { count } = await tx.transaction.createMany({ data: txRows, skipDuplicates: true });
    applied = count;
    if (count < txRows.length) await assertSkippedRowsAreMine(tx, userId, txRows, planned);
  }

  if (planned.length === 0) return { transactions: [], recurring: [], applied: 0, truncated: [], skipped };

  // Report the rows as they are now, including ones a concurrent call inserted for the same
  // occurrences, so this client ends up consistent with the database either way.
  const [transactions, recurring] = await Promise.all([
    tx.transaction.findMany({
      where: { userId, id: { in: planned.flatMap((p) => p.occurrences.map((o) => o.id)) } },
      orderBy: { date: "asc" },
    }),
    tx.recurringTransaction.findMany({
      where: { userId, id: { in: planned.map((p) => p.id) } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return { transactions, recurring, applied, truncated, skipped };
}
