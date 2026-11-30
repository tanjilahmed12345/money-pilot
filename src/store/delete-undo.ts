/**
 * Delete a row now and offer Undo for a few seconds (T30).
 *
 * The delete is the store's normal optimistic delete (rollback and error toast included). The
 * toast "Deleted <name>" carries an Undo button; Undo calls `restoreDeleted`, which re-creates the
 * row with the same id through the create endpoint, queued behind a delete still in flight.
 */
import { useStore } from "@/store";
import { emitToast } from "@/lib/toast-bus";
import { selectLegacyPair, pairedTransactionId } from "@/lib/lend-borrow-pair";
import { UNDO_TOAST_MS, buildUndoPayload, deletedMessage, type UndoKind, type UndoPayload } from "@/lib/undo-delete";

type State = ReturnType<typeof useStore.getState>;

const LIST: Record<UndoKind, keyof State> = {
  transaction: "transactions",
  budget: "budgets",
  goal: "savingsGoals",
  recurring: "recurringTransactions",
  asset: "assets",
  liability: "liabilities",
  lendBorrow: "lendBorrowTransactions",
  category: "categories",
};

/** Category of the transaction paired with lend/borrow entry `id` (deterministic or legacy pair). */
function pairedCategoryOf(state: State, id: string): string | undefined {
  const lb = state.lendBorrowTransactions.find((r) => r.id === id);
  if (!lb) return undefined;
  const det = pairedTransactionId(id);
  const direct = state.transactions.find((t) => t.id === det);
  if (direct) return direct.category;
  return selectLegacyPair(
    state.transactions,
    lb,
    state.lendBorrowTransactions,
    new Set(state.transactions.map((t) => t.id))
  )?.category;
}

/**
 * Snapshot of row `id` for Undo, or why there is none: "missing" (no such row) or "unsafe" (the
 * row could not be re-created, so the caller must ask for confirmation instead).
 */
export function snapshotForUndo(
  state: State,
  kind: UndoKind,
  id: string
): { status: "ok"; payload: UndoPayload } | { status: "missing" | "unsafe" } {
  const list = state[LIST[kind]] as unknown as { id: string }[];
  const index = list.findIndex((r) => r.id === id);
  if (index < 0) return { status: "missing" };
  const pairedCategory = kind === "lendBorrow" ? pairedCategoryOf(state, id) : undefined;
  const payload = buildUndoPayload(kind, list[index], { index, pairedCategory });
  return payload ? { status: "ok", payload } : { status: "unsafe" };
}

/** Run the store's own delete for `kind`. */
function runDelete(state: State, kind: UndoKind, id: string): void {
  switch (kind) {
    case "transaction":
      return state.deleteTransaction(id);
    case "budget":
      return state.deleteBudget(id);
    case "goal":
      return state.deleteSavingsGoal(id);
    case "recurring":
      return state.deleteRecurring(id);
    case "asset":
      return state.deleteAsset(id);
    case "liability":
      return state.deleteLiability(id);
    case "lendBorrow":
      return state.deleteLendBorrow(id);
    case "category":
      return state.deleteCategory(id);
  }
}

/** Delete without Undo (after the user confirmed in a dialog). */
export function deleteConfirmed(kind: UndoKind, id: string): void {
  runDelete(useStore.getState(), kind, id);
}

export interface DeleteUndoOptions {
  /**
   * Called right after the delete and again right after an Undo (both change the store at once),
   * for side effects that must follow the data, such as the net-worth snapshot.
   */
  onChange?: () => void;
}

/**
 * Delete row `id` immediately and raise "Deleted <name>" with an Undo button for ~6 s.
 * Returns "deleted", "missing" (nothing done) or "unsafe" (nothing done: ask for confirmation,
 * then call `deleteConfirmed`).
 */
export function deleteWithUndo(
  kind: UndoKind,
  id: string,
  opts: DeleteUndoOptions = {}
): "deleted" | "missing" | "unsafe" {
  const state = useStore.getState();
  const snap = snapshotForUndo(state, kind, id);
  if (snap.status !== "ok") return snap.status;
  const { payload } = snap;

  const categoryName =
    payload.kind === "budget" ? state.categories.find((c) => c.id === payload.row.category)?.name : undefined;
  const message = deletedMessage(payload, payload.kind === "budget" && payload.row.category === "overall" ? "Overall" : categoryName);

  runDelete(state, kind, id);
  opts.onChange?.();
  emitToast({
    message,
    type: "success",
    duration: UNDO_TOAST_MS,
    action: {
      label: "Undo",
      onClick: () => {
        useStore.getState().restoreDeleted(payload);
        opts.onChange?.();
      },
    },
  });
  return "deleted";
}
