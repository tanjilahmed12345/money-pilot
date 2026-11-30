import type { RecurringTransaction, Transaction } from "@/types";
import { upsertById } from "@/lib/upsert";
import {
  hasPendingCell,
  hasPendingMutation,
  mutationClock,
  onIdle,
  onMutationStateReset,
  touchedSince,
} from "@/store/mutate";

/** "Is a local mutation queued or in flight on this entity key?" (`slice:id`). */
export type PendingCheck = (key: string) => boolean;

/**
 * Merge the transactions of a recurring-apply reply into the local list.
 *
 * The server only ever INSERTS these rows (deterministic ids), so a row the store already has is
 * never replaced: the local copy may carry an edit the server has not seen yet. A row with a
 * mutation pending on its key (for example a delete in flight) is skipped too, so a reply can
 * not bring back something the user just removed. Unknown rows go to the front, newest first.
 */
export function mergeAppliedTransactions(
  local: Transaction[],
  incoming: Transaction[],
  isPending: PendingCheck = hasPendingMutation
): Transaction[] {
  if (incoming.length === 0) return local;
  const known = new Set(local.map((t) => t.id));
  const fresh = incoming.filter((t) => !known.has(t.id) && !isPending(`transactions:${t.id}`));
  return upsertById(local, fresh);
}

/**
 * Merge the recurring items of a recurring-apply reply into the local list.
 *
 * The apply call changes exactly one field of an item, `nextDueDate`. So for an item the store
 * has, only that field is taken from the server, and only when no mutation is pending on the
 * row (a queued edit or delete would otherwise be undone, or its rollback snapshot made wrong).
 * Items the store does not have are ignored: apply never creates an item, so an unknown id is
 * one the user just deleted (or another tab made), and hydration brings the latter.
 *
 * `onSkip(id, nextDueDate)` is called for every merge skipped because of a pending mutation, so
 * the caller can reconcile it once the row settles (see `deferDueMerge`).
 */
export function mergeAppliedRecurring(
  local: RecurringTransaction[],
  incoming: RecurringTransaction[],
  isPending: PendingCheck = hasPendingMutation,
  onSkip?: (id: string, nextDueDate: string) => void
): RecurringTransaction[] {
  if (incoming.length === 0) return local;
  const dueById = new Map<string, string>();
  for (const r of incoming) if (r.nextDueDate) dueById.set(r.id, r.nextDueDate);
  return mergeDueDates(local, dueById, isPending, onSkip);
}

/** Set `nextDueDate` per item id with the same rules as `mergeAppliedRecurring`. */
export function mergeDueDates(
  local: RecurringTransaction[],
  dueById: Map<string, string>,
  isPending: PendingCheck,
  onSkip?: (id: string, nextDueDate: string) => void
): RecurringTransaction[] {
  let changed = false;
  const next = local.map((row) => {
    const due = dueById.get(row.id);
    if (due === undefined || due === row.nextDueDate) return row;
    if (isPending(`recurringTransactions:${row.id}`)) {
      onSkip?.(row.id, due);
      return row;
    }
    changed = true;
    return { ...row, nextDueDate: due };
  });
  return changed ? next : local;
}

/** Server due dates whose merge was skipped, waiting for the row's mutations to settle. */
const deferred = new Map<string, { nextDueDate: string; since: number }>();

/**
 * Remember a `nextDueDate` merge that was skipped because the row had a pending mutation, and
 * apply it once that row is idle. `merge(id, nextDueDate)` must apply it to the store (through
 * `mergeAppliedRecurring`, which skips again if the row is busy again).
 *
 * The user's own edit of `nextDueDate` wins: if a pending mutation already writes that field,
 * nothing is remembered; if one is made after the skip, the remembered value is dropped. A newer
 * server value for the same row replaces an older remembered one.
 *
 * Limitation: if the user's edit of the date fails and is rolled back, the field was still
 * touched, so the server's value is not applied until the next hydration (the database has it).
 */
export function deferDueMerge(id: string, nextDueDate: string, merge: (id: string, nextDueDate: string) => void): void {
  const cell = `recurringTransactions:${id}#nextDueDate`;
  if (hasPendingCell(cell)) return;
  deferred.set(id, { nextDueDate, since: mutationClock() });
  onIdle(`recurringTransactions:${id}`, () => {
    const entry = deferred.get(id);
    if (!entry) return;
    deferred.delete(id);
    if (touchedSince(cell, entry.since)) return;
    merge(id, entry.nextDueDate);
  });
}

/**
 * Drop remembered merges. Called when the store is replaced from the server (`hydrateFromDb`)
 * and together with `resetMutationState`. (Sign-out reloads the page, which clears module state.)
 */
export function resetDeferredDue(): void {
  deferred.clear();
}
onMutationStateReset(resetDeferredDue);
