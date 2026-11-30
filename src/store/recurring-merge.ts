import type { RecurringTransaction, Transaction } from "@/types";
import { upsertById } from "@/lib/upsert";
import { hasPendingMutation } from "@/store/mutate";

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
 */
export function mergeAppliedRecurring(
  local: RecurringTransaction[],
  incoming: RecurringTransaction[],
  isPending: PendingCheck = hasPendingMutation
): RecurringTransaction[] {
  if (incoming.length === 0) return local;
  const dueById = new Map<string, string>();
  for (const r of incoming) if (r.nextDueDate) dueById.set(r.id, r.nextDueDate);

  let changed = false;
  const next = local.map((row) => {
    const due = dueById.get(row.id);
    if (due === undefined || due === row.nextDueDate) return row;
    if (isPending(`recurringTransactions:${row.id}`)) return row;
    changed = true;
    return { ...row, nextDueDate: due };
  });
  return changed ? next : local;
}
