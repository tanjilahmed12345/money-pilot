"use client";

import { create } from "zustand";
import {
  Transaction,
  Category,
  Budget,
  Settings,
  Currency,
  ThemeMode,
  RecurringTransaction,
  SavingsGoal,
  Asset,
  Liability,
  NetWorthSnapshot,
  LendBorrowTransaction,
} from "@/types";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import { api, type RecurringApplyResult } from "@/lib/api";
import {
  deferDueMerge,
  mergeAppliedRecurring,
  mergeAppliedTransactions,
  mergeDueDates,
  resetDeferredDue,
} from "@/store/recurring-merge";
import { mergeSnapshot } from "@/lib/net-worth-snapshot";
import { liabilityToClient } from "@/lib/liability-type";
import { LIMITS } from "@/lib/validation-rules";
import { errorStatus } from "@/lib/api-error";
import type { UndoPayload } from "@/lib/undo-delete";
import { planBudgetReassign } from "@/lib/category-usage";
import { generateDemoData, isDemoGoal, selectDemoRows, type DemoSelection } from "@/lib/demo-data";
import {
  FALLBACK_CATEGORY_ID,
  pairedTransactionFields,
  pairedTransactionId,
  pairedTransactionPatch,
  selectLegacyPair,
} from "@/lib/lend-borrow-pair";
import {
  ABSENT,
  hasPendingMutation,
  mutate,
  resolveId,
  setIdAlias,
  tombstones,
  type Cell,
  type RollbackContext,
} from "@/store/mutate";

// Every write goes through `mutate` (src/store/mutate.ts): optimistic apply, a serialised remote
// call per entity, rollback of only the affected row/field on failure, and a
// "Couldn't save — <action>. Retry?" toast. See that file for the ordering and rollback policy.

interface TransactionSlice {
  transactions: Transaction[];
  addTransaction: (t: Omit<Transaction, "id">) => void;
  updateTransaction: (id: string, t: Partial<Transaction>) => void;
  deleteTransaction: (id: string) => void;
  clearTransactions: () => void;
  importTransactions: (t: Transaction[]) => void;
}

interface CategorySlice {
  categories: Category[];
  addCategory: (c: Omit<Category, "id">) => void;
  updateCategory: (id: string, c: Partial<Category>) => void;
  deleteCategory: (id: string) => void;
  resetCategories: () => void;
}

interface BudgetSlice {
  budgets: Budget[];
  setBudget: (category: string, amount: number, month: string) => void;
  deleteBudget: (id: string) => void;
  clearBudgets: () => void;
  /** Copies every budget of `fromMonth` that `toMonth` lacks, as one write. Returns how many. */
  copyBudgets: (fromMonth: string, toMonth: string) => number;
}

interface RecurringSlice {
  recurringTransactions: RecurringTransaction[];
  addRecurring: (r: Omit<RecurringTransaction, "id">) => void;
  updateRecurring: (id: string, r: Partial<RecurringTransaction>) => void;
  deleteRecurring: (id: string) => void;
  /** Merge the result of POST /api/recurring/apply (rows the server already saved) by id. No sync. */
  applyRecurringResult: (result: Pick<RecurringApplyResult, "transactions" | "recurring">) => void;
}

interface SavingsSlice {
  savingsGoals: SavingsGoal[];
  addSavingsGoal: (g: Omit<SavingsGoal, "id">) => void;
  updateSavingsGoal: (id: string, g: Partial<SavingsGoal>) => void;
  deleteSavingsGoal: (id: string) => void;
  addToSavings: (id: string, amount: number) => void;
  withdrawFromSavings: (id: string, amount: number) => void;
}

interface NetWorthSlice {
  assets: Asset[];
  liabilities: Liability[];
  netWorthSnapshots: NetWorthSnapshot[];
  addAsset: (a: Omit<Asset, "id">) => void;
  updateAsset: (id: string, a: Partial<Asset>) => void;
  deleteAsset: (id: string) => void;
  addLiability: (l: Omit<Liability, "id">) => void;
  updateLiability: (id: string, l: Partial<Liability>) => void;
  deleteLiability: (id: string) => void;
  takeSnapshot: (month: string) => void;
  /** Adds a server-created snapshot for a month that is missing locally; never overwrites. */
  mergeServerSnapshot: (snapshot: NetWorthSnapshot) => void;
}

interface MerchantMapSlice {
  merchantMap: Record<string, string>;
  setMerchantCategory: (merchant: string, categoryId: string) => void;
  deleteMerchantMapping: (merchant: string) => void;
}

interface AiSummarySlice {
  aiSummary: {
    text: string;
    generatedAt: string;
    transactionCount: number;
  } | null;
  setAiSummary: (summary: { text: string; generatedAt: string; transactionCount: number }) => void;
  clearAiSummary: () => void;
}

interface SettingsSlice {
  settings: Settings;
  setTheme: (theme: ThemeMode) => void;
  setCurrency: (currency: Currency) => void;
  resetSettings: () => void;
}

interface LendBorrowSlice {
  lendBorrowTransactions: LendBorrowTransaction[];
  /**
   * Adds the entry and its paired transaction (deterministic id) as one optimistic change.
   * `category` is the paired transaction's category; default is the user's "Others".
   */
  addLendBorrow: (t: Omit<LendBorrowTransaction, "id">, category?: string) => void;
  /** Updates the entry and its paired transaction; `category` (optional) recategorises the pair. */
  updateLendBorrow: (id: string, t: Partial<LendBorrowTransaction>, category?: string) => void;
  /** Deletes the entry and its paired transaction. */
  deleteLendBorrow: (id: string) => void;
}

interface DemoSlice {
  /**
   * Adds the demo set for an empty account: one bulk transaction import, the goal (unless a demo
   * goal already exists) and the budgets. Returns null (and changes nothing) when any transaction
   * exists, which also makes a double call a no-op.
   */
  loadDemoData: () => { transactions: number; budgetIds: string[] } | null;
  /**
   * Removes the demo rows as ONE mutation (one request, one rollback, one failure toast). Demo
   * transactions and the goal are found by data; `budgetIds` are the remembered demo budget ids.
   * Returns the selection removed, or null when there is nothing to remove (so a double call is a
   * no-op). `onSuccess` runs only after the server confirmed the delete.
   */
  removeDemoData: (budgetIds: string[], onSuccess?: (removed: DemoSelection) => void) => DemoSelection | null;
}

interface UndoSlice {
  /**
   * Undo of a delete (T30): re-creates the row with the SAME id and fields through the create
   * endpoint (lend/borrow: both rows). Queued behind any delete of that row still in flight, so
   * the server sees delete then create. A 409 counts as success (the row is already there).
   */
  restoreDeleted: (payload: UndoPayload) => void;
  /**
   * "Move them to <target> and delete" (T30): moves every transaction, recurring item, savings goal and
   * budget of `fromId` to `toId` and deletes `fromId` as ONE optimistic mutation and ONE request. Returns
   * false (and changes nothing) when either category is missing or they are the same.
   */
  reassignCategoryAndDelete: (fromId: string, toId: string) => boolean;
}

interface HydrationSlice {
  _dbHydrated: boolean;
  _hydrationError: string | null;
  hydrateFromDb: () => Promise<void>;
}

type Store = TransactionSlice &
  CategorySlice &
  BudgetSlice &
  RecurringSlice &
  SavingsSlice &
  NetWorthSlice &
  MerchantMapSlice &
  AiSummarySlice &
  SettingsSlice &
  LendBorrowSlice &
  DemoSlice &
  UndoSlice &
  HydrationSlice & {
    resetAll: () => void;
  };

// ─── Row helpers (shared by every list slice) ───────────────

type ListSlice =
  | "transactions"
  | "categories"
  | "budgets"
  | "recurringTransactions"
  | "savingsGoals"
  | "assets"
  | "liabilities"
  | "lendBorrowTransactions"
  | "netWorthSnapshots";

type RowOf<K extends ListSlice> = Store[K] extends (infer R)[] ? R : never;
type AnyRow = Record<string, unknown>;

/** Slices whose newest row is shown first. */
const PREPEND = new Set<ListSlice>(["transactions", "lendBorrowTransactions"]);
/** Net-worth snapshots are keyed by month, everything else by id. */
const ID_FIELD: Partial<Record<ListSlice, string>> = { netWorthSnapshots: "month" };

const LIST_SLICES: ListSlice[] = [
  "transactions",
  "categories",
  "budgets",
  "recurringTransactions",
  "savingsGoals",
  "assets",
  "liabilities",
  "netWorthSnapshots",
  "lendBorrowTransactions",
];

const idOf = (slice: ListSlice, row: AnyRow) => String(row[ID_FIELD[slice] ?? "id"]);
const rowKey = (slice: string, id: string) => `${slice}:${id}`;

export const useStore = create<Store>()(
  (set, get) => {
    const rows = (slice: ListSlice) => get()[slice] as unknown as AnyRow[];
    const putRows = (slice: ListSlice, next: AnyRow[]) =>
      set({ [slice]: next } as unknown as Partial<Store>);

    /** Optimistic insert of one row: its row key, the apply step and the undo (remove it again). */
    const rowAdd = (slice: ListSlice, r: AnyRow) => {
      const id = idOf(slice, r);
      return {
        rk: rowKey(slice, id),
        apply: () => {
          const rest = rows(slice).filter((x) => idOf(slice, x) !== id);
          putRows(slice, PREPEND.has(slice) ? [r, ...rest] : [...rest, r]);
        },
        rollback: () => putRows(slice, rows(slice).filter((x) => idOf(slice, x) !== id)),
      };
    };

    const addRow = <K extends ListSlice>(
      slice: K,
      row: RowOf<K>,
      action: string,
      remote: () => Promise<unknown>,
      onSuccess?: (result: unknown, ctx: { idle(key: string): boolean }) => void
    ) => {
      const add = rowAdd(slice, row as unknown as AnyRow);
      return mutate(() => ({
        action,
        keys: [add.rk],
        rows: [add.rk],
        creates: add.rk,
        apply: add.apply,
        // The server never saw this row, so it must not stay in the UI.
        rollback: add.rollback,
        remote,
        onSuccess,
      }));
    };

    /** Field-level optimistic patch of one row: its row key, undoable cells and the apply step. */
    const rowPatch = (slice: ListSlice, id: string, patch: AnyRow) => {
      const rk = rowKey(slice, id);
      const fields = Object.keys(patch);
      const cells: Cell[] = fields.map((f) => ({
        id: `${rk}#${f}`,
        read: () => {
          const row = rows(slice).find((x) => idOf(slice, x) === id) ?? tombstones.get(rk)?.row;
          return row && f in row ? row[f] : ABSENT;
        },
        write: (v) => {
          const withField = (row: AnyRow): AnyRow => {
            const next = { ...row };
            if (v === ABSENT) delete next[f];
            else next[f] = v;
            return next;
          };
          const list = rows(slice);
          if (list.some((x) => idOf(slice, x) === id)) {
            putRows(slice, list.map((x) => (idOf(slice, x) === id ? withField(x) : x)));
          } else {
            const t = tombstones.get(rk);
            if (t) t.row = withField(t.row);
          }
        },
      }));
      const apply = () => {
        if (rows(slice).some((x) => idOf(slice, x) === id)) {
          putRows(slice, rows(slice).map((x) => (idOf(slice, x) === id ? { ...x, ...patch } : x)));
          return;
        }
        // The row is optimistically deleted. If that delete fails the row is restored from
        // the tombstone, so the edit (which still goes to the server) must be in it.
        const t = tombstones.get(rk);
        if (t) t.row = { ...t.row, ...patch };
      };
      return { rk, cells, apply };
    };

    const updateRow = <K extends ListSlice>(
      slice: K,
      id: string,
      patch: Partial<RowOf<K>>,
      action: string,
      remote: () => Promise<unknown>
    ) =>
      mutate(() => {
        const p = rowPatch(slice, id, patch as AnyRow);
        return { action, keys: [p.rk], rows: [p.rk], cells: p.cells, apply: p.apply, remote };
      });

    /**
     * Optimistic removal of one row: the row key, the apply step (leaves a tombstone so late edits
     * and rollbacks can find the row), the rollback (puts it back where it was) and the cleanup.
     */
    const rowRemoval = (slice: ListSlice, id: string) => {
      const rk = rowKey(slice, id);
      const list = rows(slice);
      const idx = list.findIndex((x) => idOf(slice, x) === id);
      const row = idx >= 0 ? list[idx] : undefined;
      return {
        rk,
        /** The row as it was before removal, and where it sat (for later reconciliation). */
        row,
        idx,
        apply: () => {
          if (row) tombstones.set(rk, { row });
          putRows(slice, rows(slice).filter((x) => idOf(slice, x) !== id));
        },
        rollback: () => {
          const restored = tombstones.get(rk)?.row;
          tombstones.delete(rk);
          if (!restored) return;
          const current = rows(slice);
          if (current.some((x) => idOf(slice, x) === id)) return;
          const next = [...current];
          next.splice(Math.min(idx, next.length), 0, restored);
          putRows(slice, next);
        },
        cleanup: () => {
          tombstones.delete(rk);
        },
      };
    };

    const removeRow = (
      slice: ListSlice,
      id: string,
      action: string,
      remote: () => Promise<unknown>,
      opts: { notFoundIsSuccess?: boolean } = {}
    ) =>
      mutate(() => {
        const r = rowRemoval(slice, id);
        return {
          action,
          keys: [r.rk],
          rows: [r.rk],
          // 404 = already deleted elsewhere: the end state the user asked for. Budgets opt out
          // (a 404 there can mean the server holds the row under a different id).
          notFoundIsSuccess: opts.notFoundIsSuccess ?? true,
          deletes: true,
          apply: r.apply,
          rollback: r.rollback,
          remote,
          cleanup: r.cleanup,
        };
      });

    // ─── Lend/borrow + paired transaction (T22) ───────────────
    // One server call writes both rows atomically, so each optimistic change touches both rows
    // and a failure undoes both. The paired transaction's id is derived from the lend/borrow id
    // (src/lib/lend-borrow-pair.ts), so the client and server agree without a lookup.

    /** The user's "Others" category id when they have one, else the seeded default id. */
    const defaultLendBorrowCategory = () =>
      get().categories.find((c) => c.name.trim().toLowerCase() === "others")?.id ?? FALLBACK_CATEGORY_ID;

    /**
     * Id of the transaction paired with lend/borrow row `lb`: the deterministic id when that row
     * is loaded, else the one legacy (random id) transaction that matches it, else undefined.
     */
    const pairIdFor = (lb: LendBorrowTransaction): string | undefined => {
      const det = pairedTransactionId(lb.id);
      const txs = get().transactions;
      if (txs.some((t) => t.id === det)) return det;
      // Same rule as the server (selectLegacyPair): one unambiguous legacy match, else none.
      return selectLegacyPair(txs, lb, get().lendBorrowTransactions, new Set(txs.map((t) => t.id)))?.id;
    };

    /** `pairedTransactionId` from a lend-borrow PATCH/DELETE reply (undefined: not reported). */
    const serverPairId = (result: unknown): string | null | undefined => {
      const v = (result as { pairedTransactionId?: unknown } | null)?.pairedTransactionId;
      return typeof v === "string" || v === null ? v : undefined;
    };

    /** Edit or remove the transaction the server named, when nothing else is queued on its row. */
    const patchTransactionRow = (rowId: string, fn: (t: Transaction) => Transaction) =>
      set((st) => ({ transactions: st.transactions.map((t) => (t.id === rowId ? fn(t) : t)) }));

    /**
     * Undo of a bulk list change. Rows that existed before come back unless a newer mutation
     * touched them (then the current state wins); rows the bulk op introduced go away; rows
     * added by newer mutations stay.
     */
    const rollbackReplace = (
      slice: ListSlice,
      before: AnyRow[],
      applied: AnyRow[],
      ctx: RollbackContext
    ) => {
      const beforeIds = new Set(before.map((r) => idOf(slice, r)));
      const appliedIds = new Set(applied.map((r) => idOf(slice, r)));
      const current = rows(slice);
      const currentById = new Map(current.map((r) => [idOf(slice, r), r]));
      const restored = before.flatMap((r) => {
        const id = idOf(slice, r);
        if (ctx.isLatestOnRow(rowKey(slice, id))) return [r];
        const c = currentById.get(id);
        return c ? [c] : [];
      });
      const newer = current.filter((r) => {
        const id = idOf(slice, r);
        return !beforeIds.has(id) && !appliedIds.has(id);
      });
      putRows(slice, PREPEND.has(slice) ? [...newer, ...restored] : [...restored, ...newer]);
    };

    /** Bulk change of one list: `replace` swaps the whole slice, `prepend` adds rows on top. */
    const bulkList = (
      slice: ListSlice,
      applied: AnyRow[],
      mode: "replace" | "prepend",
      action: string,
      remote: () => Promise<unknown>
    ) =>
      mutate(() => {
        const before = [...rows(slice)];
        // Prepending skips ids already present, so apply and rollback cover only new rows and a
        // failed import cannot remove a row that was there before.
        // Ids repeated inside the payload keep their first row (the server's skipDuplicates does the same).
        const present = new Set(mode === "replace" ? [] : before.map((r) => idOf(slice, r)));
        const rowsApplied = applied.filter((r) => {
          const id = idOf(slice, r);
          if (present.has(id)) return false;
          present.add(id);
          return true;
        });
        const touchedIds = new Set([...before, ...rowsApplied].map((r) => idOf(slice, r)));
        return {
          action,
          bulk: [slice],
          rows: [...touchedIds].map((id) => rowKey(slice, id)),
          apply: () =>
            putRows(slice, mode === "replace" ? rowsApplied : [...rowsApplied, ...rows(slice)]),
          rollback: (ctx) =>
            rollbackReplace(slice, mode === "replace" ? before : [], rowsApplied, ctx),
          remote,
        };
      });

    const settingCells = (fields: string[]): Cell[] =>
      fields.map((f) => ({
        id: `settings#${f}`,
        read: () => (get().settings as unknown as AnyRow)[f],
        write: (v) => set((s) => ({ settings: { ...s.settings, [f]: v } })),
      }));

    const merchantCell = (key: string): Cell => ({
      id: `merchantMap#${key}`,
      read: () => (key in get().merchantMap ? get().merchantMap[key] : ABSENT),
      write: (v) =>
        set((s) => {
          const next = { ...s.merchantMap };
          if (v === ABSENT) delete next[key];
          else next[key] = v as string;
          return { merchantMap: next };
        }),
    });

    const aiSummaryCell: Cell = {
      id: "aiSummary",
      read: () => get().aiSummary,
      write: (v) => set({ aiSummary: v as Store["aiSummary"] }),
    };

    /**
     * Budget ids the server assigned that differ from the client's. Always records an alias
     * (later calls on the local id resolve through it). The id in state is swapped only when
     * nothing else is queued on the local id; otherwise the local id stays and the alias covers
     * the queued and later calls.
     */
    const adoptBudgetIds = (pairs: [string, unknown][], idle: (key: string) => boolean) => {
      for (const [localId, serverId] of pairs) {
        if (typeof serverId !== "string" || serverId === "" || serverId === localId) continue;
        setIdAlias(localId, serverId);
        if (!idle(rowKey("budgets", localId))) continue;
        set((state) => {
          const serverRowExists = state.budgets.some((b) => b.id === serverId);
          return {
            budgets: serverRowExists
              ? state.budgets.filter((b) => b.id !== localId)
              : state.budgets.map((b) => (b.id === localId ? { ...b, id: serverId } : b)),
          };
        });
      }
    };

    // ─── Undo of deletes (T30) ───────────────────────────────

    /** An undo's create answering 409 means the row is already on the server: that is success. */
    const tolerateConflict = (remote: () => Promise<unknown>) => async () => {
      try {
        return await remote();
      } catch (err) {
        if (errorStatus(err) === 409) return undefined;
        throw err;
      }
    };

    /** Put `row` back at `index` (clamped), replacing any copy with the same id. */
    const insertAt = (slice: ListSlice, row: AnyRow, index: number) => {
      const id = idOf(slice, row);
      const next = rows(slice).filter((x) => idOf(slice, x) !== id);
      next.splice(Math.max(0, Math.min(index, next.length)), 0, row);
      putRows(slice, next);
    };

    /**
     * Re-create a deleted row with its original id. Keyed on the row, so it runs after a delete of
     * the same row that is still in flight (per-key queue); the optimistic row appears at once.
     */
    const restoreRow = (
      slice: ListSlice,
      row: AnyRow,
      index: number,
      action: string,
      remote: () => Promise<unknown>,
      onSuccess?: (result: unknown, ctx: { idle(key: string): boolean }) => void
    ) => {
      const add = rowAdd(slice, row);
      return mutate(() => ({
        action,
        keys: [add.rk],
        rows: [add.rk],
        creates: add.rk,
        restores: add.rk,
        apply: () => insertAt(slice, row, index),
        rollback: add.rollback,
        remote: tolerateConflict(remote),
        onSuccess,
      }));
    };

    /**
     * Lend/borrow entry plus its paired transaction (deterministic id) as one optimistic change
     * and one request: shared by addLendBorrow and the undo of a delete.
     */
    const createLendBorrowRows = (
      item: LendBorrowTransaction,
      cat: string,
      opts: { action: string; index?: number; tolerateConflict?: boolean }
    ) => {
      const paired: Transaction = { ...pairedTransactionFields(item, cat), id: pairedTransactionId(item.id) };
      const call = () => api.lendBorrow.create({ ...item, category: cat });
      mutate(() => {
        const lb = rowAdd("lendBorrowTransactions", item as unknown as AnyRow);
        const tx = rowAdd("transactions", paired as unknown as AnyRow);
        return {
          action: opts.action,
          keys: [lb.rk, tx.rk],
          rows: [lb.rk, tx.rk],
          creates: [lb.rk, tx.rk],
          // An Undo (tolerateConflict) re-creates rows a failed delete may still have on the server.
          restores: opts.tolerateConflict ? [lb.rk, tx.rk] : undefined,
          apply: () => {
            if (opts.index === undefined) lb.apply();
            else insertAt("lendBorrowTransactions", item as unknown as AnyRow, opts.index);
            tx.apply();
          },
          // The server never saw either row.
          rollback: () => {
            lb.rollback();
            tx.rollback();
          },
          remote: opts.tolerateConflict ? tolerateConflict(call) : call,
        };
      });
    };

    /** Savings add/withdraw: a delta applied on the server, undone locally by its inverse. */
    const adjustSavings = (id: string, delta: number, action: string) => {
      if (!Number.isFinite(delta)) return;
      const rk = rowKey("savingsGoals", id);
      mutate(() => {
        let applied = 0;
        return {
          action,
          keys: [rk],
          rows: [rk],
          // A blind re-send after a network error could add the delta twice.
          idempotent: false,
          apply: () =>
            set((state) => ({
              savingsGoals: state.savingsGoals.map((g) => {
                if (g.id !== id) return g;
                const next = Math.max(0, g.savedAmount + delta);
                applied = next - g.savedAmount;
                return { ...g, savedAmount: next };
              }),
            })),
          rollback: () =>
            set((state) => ({
              savingsGoals: state.savingsGoals.map((g) =>
                g.id === id ? { ...g, savedAmount: Math.max(0, g.savedAmount - applied) } : g
              ),
            })),
          // The client sends the requested delta, not its own clamped result, so the server
          // stays the arbiter (another tab may have changed the balance).
          remote: () => api.savingsGoals.adjust(id, delta),
          onSuccess: (result, ctx) => {
            const saved = (result as { savedAmount?: unknown } | null)?.savedAmount;
            // Adopt the server's balance only when nothing newer is in flight for this goal.
            if (typeof saved === "number" && Number.isFinite(saved) && ctx.idle(rk)) {
              set((state) => ({
                savingsGoals: state.savingsGoals.map((g) =>
                  g.id === id ? { ...g, savedAmount: saved } : g
                ),
              }));
            }
          },
        };
      });
    };

    return {
    // ─── DB Hydration ───────────────────────────────────────
    _dbHydrated: false,
    _hydrationError: null,
    hydrateFromDb: async () => {
      try {
        const data = await api.fetchAll();
        // The server's rows replace the local ones, so a remembered due-date merge is moot.
        resetDeferredDue();
        set({
          transactions: data.transactions,
          // Always the server's rows: /api/data seeds the defaults for users that have none,
          // so every category shown here exists in the database and can be edited.
          categories: data.categories,
          budgets: data.budgets,
          recurringTransactions: data.recurringTransactions,
          savingsGoals: data.savingsGoals,
          assets: data.assets,
          // Defensive: the server already maps `other_liability` to "other".
          liabilities: data.liabilities.map(liabilityToClient),
          netWorthSnapshots: data.netWorthSnapshots,
          merchantMap: data.merchantMap,
          settings: data.settings ?? DEFAULT_SETTINGS,
          aiSummary: data.aiSummary,
          lendBorrowTransactions: data.lendBorrowTransactions ?? [],
          _dbHydrated: true,
          _hydrationError: null,
        });
      } catch (err) {
        console.error("[hydrateFromDb] Failed:", err);
        const message = err instanceof Error ? err.message : "Failed to load data";
        set({ _dbHydrated: true, _hydrationError: message });
      }
    },
    applyRecurringResult: ({ transactions, recurring }) => {
      const skipped: { id: string; nextDueDate: string }[] = [];
      set((state) => ({
        transactions: mergeAppliedTransactions(state.transactions, transactions),
        recurringTransactions: mergeAppliedRecurring(
          state.recurringTransactions,
          recurring,
          undefined,
          (id, nextDueDate) => skipped.push({ id, nextDueDate })
        ),
      }));
      // A due date skipped because the row was busy is applied when its mutations settle.
      const mergeLater = (id: string, nextDueDate: string) =>
        set((state) => ({
          recurringTransactions: mergeDueDates(
            state.recurringTransactions,
            new Map([[id, nextDueDate]]),
            hasPendingMutation
          ),
        }));
      for (const { id, nextDueDate } of skipped) deferDueMerge(id, nextDueDate, mergeLater);
    },

    // ─── Transactions ──────────────────────────────────────
    transactions: [],
    addTransaction: (t) => {
      const tx = { ...t, id: crypto.randomUUID() };
      addRow("transactions", tx, "add transaction", () => api.transactions.create(tx));
    },
    updateTransaction: (id, updates) => {
      updateRow("transactions", id, updates, "update transaction", () =>
        api.transactions.update(id, updates)
      );
    },
    deleteTransaction: (id) => {
      removeRow("transactions", id, "delete transaction", () => api.transactions.delete(id));
    },
    clearTransactions: () => {
      bulkList("transactions", [], "replace", "clear all transactions", () => api.transactions.clear());
    },
    importTransactions: (transactions) => {
      bulkList(
        "transactions",
        transactions as unknown as AnyRow[],
        "prepend",
        "import transactions",
        () => api.transactions.import(transactions)
      );
    },

    // ─── Categories ────────────────────────────────────────
    // Loading placeholder only (same ids as the rows the server seeds); replaced by hydrateFromDb.
    categories: DEFAULT_CATEGORIES,
    addCategory: (c) => {
      const cat = { ...c, id: crypto.randomUUID() };
      addRow("categories", cat, "add category", () => api.categories.create(cat));
    },
    updateCategory: (id, updates) => {
      updateRow("categories", id, updates, "update category", () => api.categories.update(id, updates));
    },
    deleteCategory: (id) => {
      removeRow("categories", id, "delete category", () => api.categories.delete(id));
    },
    resetCategories: () => {
      bulkList(
        "categories",
        DEFAULT_CATEGORIES as unknown as AnyRow[],
        "replace",
        "reset categories",
        () => api.categories.reset()
      );
    },

    // ─── Budgets ───────────────────────────────────────────
    budgets: [],
    setBudget: (category, amount, month) => {
      const existing = get().budgets.find((b) => b.category === category && b.month === month);
      if (existing) {
        // The server call is an upsert by (category, month), so it is idempotent.
        updateRow("budgets", existing.id, { amount }, "set budget", () =>
          api.budgets.set(category, amount, month, resolveId(existing.id))
        );
        return;
      }
      const budget: Budget = { id: crypto.randomUUID(), category, amount, month };
      addRow(
        "budgets",
        budget,
        "set budget",
        () => api.budgets.set(category, amount, month, budget.id),
        // Two tabs creating the same category+month: the server keeps the first row and returns
        // its id. Adopt it so later deletes hit the real row.
        (result, ctx) => adoptBudgetIds([[budget.id, (result as { id?: unknown } | null)?.id]], ctx.idle)
      );
    },
    deleteBudget: (id) => {
      // No notFoundIsSuccess: a 404 here may mean the row lives under another id.
      removeRow("budgets", id, "delete budget", () => api.budgets.delete(resolveId(id)), {
        notFoundIsSuccess: false,
      });
    },
    clearBudgets: () => {
      bulkList("budgets", [], "replace", "clear budgets", () => api.budgets.clear());
    },
    copyBudgets: (fromMonth, toMonth) => {
      const { budgets } = get();
      const have = new Set(budgets.filter((b) => b.month === toMonth).map((b) => b.category));
      // Ids are fixed once so a Retry recreates the same rows instead of minting new ones.
      const additions: Budget[] = budgets
        .filter((b) => b.month === fromMonth && !have.has(b.category))
        .map((b) => ({ id: crypto.randomUUID(), category: b.category, amount: b.amount, month: toMonth }));
      if (additions.length === 0) return 0;

      mutate(() => {
        const present = new Set(
          get().budgets.filter((b) => b.month === toMonth).map((b) => b.category)
        );
        const todo = additions.filter((b) => !present.has(b.category));
        const confirmed = new Set<string>();
        const adopted: [string, unknown][] = [];
        return {
          action: "copy budgets",
          keys: todo.map((b) => rowKey("budgets", b.id)),
          rows: todo.map((b) => rowKey("budgets", b.id)),
          apply: () => set((state) => ({ budgets: [...state.budgets, ...todo] })),
          // Keep the rows the server already confirmed; drop the rest.
          rollback: () => {
            const drop = new Set(todo.filter((b) => !confirmed.has(b.id)).map((b) => b.id));
            set((state) => ({ budgets: state.budgets.filter((b) => !drop.has(b.id)) }));
          },
          remote: async () => {
            for (const b of todo) {
              const res = await api.budgets.set(b.category, b.amount, b.month, b.id);
              confirmed.add(b.id);
              const serverId = (res as { id?: unknown } | null)?.id;
              if (typeof serverId === "string" && serverId !== "" && serverId !== b.id) adopted.push([b.id, serverId]);
            }
          },
          onSuccess: (_result, ctx) => adoptBudgetIds(adopted, ctx.idle),
        };
      });
      return additions.length;
    },

    // ─── Recurring Transactions ────────────────────────────
    recurringTransactions: [],
    addRecurring: (r) => {
      const rec = { ...r, id: crypto.randomUUID() };
      addRow("recurringTransactions", rec, "add recurring transaction", () => api.recurring.create(rec));
    },
    updateRecurring: (id, updates) => {
      updateRow("recurringTransactions", id, updates, "update recurring transaction", () =>
        api.recurring.update(id, updates)
      );
    },
    deleteRecurring: (id) => {
      removeRow("recurringTransactions", id, "delete recurring transaction", () =>
        api.recurring.delete(id)
      );
    },

    // ─── Savings Goals ─────────────────────────────────────
    savingsGoals: [],
    addSavingsGoal: (g) => {
      const goal = { ...g, id: crypto.randomUUID() };
      addRow("savingsGoals", goal, "add savings goal", () => api.savingsGoals.create(goal));
    },
    updateSavingsGoal: (id, updates) => {
      // savedAmount changes only through addToSavings / withdrawFromSavings (server-side delta),
      // never as an absolute value that could overwrite another tab's deposit.
      const { savedAmount: _ignored, ...safe } = updates;
      void _ignored;
      if (Object.keys(safe).length === 0) return;
      updateRow("savingsGoals", id, safe, "update savings goal", () =>
        api.savingsGoals.update(id, safe)
      );
    },
    deleteSavingsGoal: (id) => {
      removeRow("savingsGoals", id, "delete savings goal", () => api.savingsGoals.delete(id));
    },
    addToSavings: (id, amount) => {
      if (!get().savingsGoals.some((g) => g.id === id)) return;
      adjustSavings(id, amount, "add funds to savings goal");
    },
    withdrawFromSavings: (id, amount) => {
      if (!get().savingsGoals.some((g) => g.id === id)) return;
      adjustSavings(id, -amount, "withdraw from savings goal");
    },

    // ─── Net Worth ─────────────────────────────────────────
    assets: [],
    liabilities: [],
    netWorthSnapshots: [],
    addAsset: (a) => {
      const asset = { ...a, id: crypto.randomUUID() };
      addRow("assets", asset, "add asset", () => api.assets.create(asset));
    },
    updateAsset: (id, updates) => {
      updateRow("assets", id, updates, "update asset", () => api.assets.update(id, updates));
    },
    deleteAsset: (id) => {
      removeRow("assets", id, "delete asset", () => api.assets.delete(id));
    },
    addLiability: (l) => {
      const liability = { ...l, id: crypto.randomUUID() };
      addRow("liabilities", liability, "add liability", () => api.liabilities.create(liability));
    },
    updateLiability: (id, updates) => {
      updateRow("liabilities", id, updates, "update liability", () =>
        api.liabilities.update(id, updates)
      );
    },
    deleteLiability: (id) => {
      removeRow("liabilities", id, "delete liability", () => api.liabilities.delete(id));
    },
    takeSnapshot: (month) => {
      const state = get();
      const totalAssets = state.assets.reduce((s, a) => s + a.amount, 0);
      const totalLiabilities = state.liabilities.reduce((s, l) => s + l.amount, 0);
      const snapshot: NetWorthSnapshot = {
        month,
        assets: totalAssets,
        liabilities: totalLiabilities,
        netWorth: totalAssets - totalLiabilities,
      };
      const rk = rowKey("netWorthSnapshots", month);
      mutate(() => {
        const before = get().netWorthSnapshots.find((s) => s.month === month);
        return {
          action: "save net worth snapshot",
          keys: [rk],
          rows: [rk],
          apply: () =>
            set((s) => ({
              netWorthSnapshots: [...s.netWorthSnapshots.filter((x) => x.month !== month), snapshot].sort(
                (a, b) => a.month.localeCompare(b.month)
              ),
            })),
          rollback: (ctx) => {
            if (!ctx.isLatestOnRow(rk)) return;
            set((s) => {
              const rest = s.netWorthSnapshots.filter((x) => x.month !== month);
              return {
                netWorthSnapshots: (before ? [...rest, before] : rest).sort((a, b) =>
                  a.month.localeCompare(b.month)
                ),
              };
            });
          },
          remote: () => api.netWorthSnapshots.take(snapshot),
        };
      });
    },

    mergeServerSnapshot: (snapshot) => {
      // Server-side data being adopted, not a user write: nothing to sync or roll back.
      set((s) => {
        const next = mergeSnapshot(s.netWorthSnapshots, snapshot);
        return next === s.netWorthSnapshots ? s : { netWorthSnapshots: next };
      });
    },

    // ─── Merchant Map ──────────────────────────────────────
    merchantMap: {},
    setMerchantCategory: (merchant, categoryId) => {
      const key = merchant.toLowerCase().trim();
      mutate(() => ({
        action: "save merchant category",
        keys: [rowKey("merchantMap", key)],
        cells: [merchantCell(key)],
        apply: () => set((state) => ({ merchantMap: { ...state.merchantMap, [key]: categoryId } })),
        remote: () => api.merchantMap.set(merchant, categoryId),
      }));
    },
    deleteMerchantMapping: (merchant) => {
      const key = merchant.toLowerCase().trim();
      mutate(() => ({
        action: "remove merchant category",
        keys: [rowKey("merchantMap", key)],
        cells: [merchantCell(key)],
        apply: () =>
          set((state) => {
            const next = { ...state.merchantMap };
            delete next[key];
            return { merchantMap: next };
          }),
        remote: () => api.merchantMap.delete(merchant),
      }));
    },

    // ─── AI Summary ────────────────────────────────────────
    aiSummary: null,
    setAiSummary: (summary) => {
      mutate(() => ({
        action: "save AI summary",
        keys: [rowKey("aiSummary", "main")],
        cells: [aiSummaryCell],
        apply: () => set({ aiSummary: summary }),
        remote: () => api.aiSummary.save(summary),
      }));
    },
    clearAiSummary: () => {
      mutate(() => ({
        action: "clear AI summary",
        keys: [rowKey("aiSummary", "main")],
        cells: [aiSummaryCell],
        apply: () => set({ aiSummary: null }),
        remote: () => api.aiSummary.clear(),
      }));
    },

    // ─── Lend & Borrow ─────────────────────────────────────
    lendBorrowTransactions: [],
    // The server creates/updates/deletes the paired transaction in the same database transaction;
    // here both rows change optimistically and roll back together.
    addLendBorrow: (t, category) => {
      const item: LendBorrowTransaction = { ...t, id: crypto.randomUUID() };
      createLendBorrowRows(item, category ?? defaultLendBorrowCategory(), { action: "add lend/borrow entry" });
    },
    updateLendBorrow: (id, updates, category) => {
      mutate(() => {
        const old = get().lendBorrowTransactions.find((r) => r.id === id);
        const lb = rowPatch("lendBorrowTransactions", id, updates as AnyRow);
        const pairId = old ? pairIdFor(old) : undefined;
        const txPatch = old ? pairedTransactionPatch(old, { ...updates, category }) : {};
        const tx = pairId && Object.keys(txPatch).length > 0 ? rowPatch("transactions", pairId, txPatch) : null;
        const touched = tx ? [lb.rk, tx.rk] : [lb.rk];
        // The guessed pair as it was before the edit, to undo a wrong guess.
        const guessedBefore = pairId
          ? (get().transactions.find((t) => t.id === pairId) as unknown as AnyRow | undefined)
          : undefined;
        return {
          action: "update lend/borrow entry",
          keys: touched,
          rows: touched,
          cells: [...lb.cells, ...(tx?.cells ?? [])],
          apply: () => {
            lb.apply();
            tx?.apply();
          },
          remote: () =>
            api.lendBorrow.update(id, category === undefined ? updates : { ...updates, category }),
          // The server says which transaction it really updated. If the local legacy guess was
          // different, undo the guess and apply the edit to the server's pair instead.
          onSuccess: (result, ctx) => {
            const serverId = serverPairId(result);
            if (serverId === undefined || serverId === (pairId ?? null)) return;
            if (pairId && !ctx.idle(rowKey("transactions", pairId))) return;
            if (serverId && !ctx.idle(rowKey("transactions", serverId))) return;
            if (pairId && guessedBefore) {
              patchTransactionRow(pairId, (t) => {
                const next = { ...t } as unknown as AnyRow;
                // Restore only fields still holding the optimistic value (never clobber newer edits).
                for (const [k, v] of Object.entries(txPatch)) if (next[k] === v) next[k] = guessedBefore[k];
                return next as unknown as Transaction;
              });
            }
            if (serverId) patchTransactionRow(serverId, (t) => ({ ...t, ...txPatch }));
          },
        };
      });
    },
    deleteLendBorrow: (id) => {
      mutate(() => {
        const old = get().lendBorrowTransactions.find((r) => r.id === id);
        const lb = rowRemoval("lendBorrowTransactions", id);
        const pairId = old ? pairIdFor(old) : undefined;
        const tx = pairId ? rowRemoval("transactions", pairId) : null;
        const touched = tx ? [lb.rk, tx.rk] : [lb.rk];
        return {
          action: "delete lend/borrow entry",
          deletes: true,
          keys: touched,
          rows: touched,
          notFoundIsSuccess: true,
          apply: () => {
            lb.apply();
            tx?.apply();
          },
          rollback: () => {
            lb.rollback();
            tx?.rollback();
          },
          remote: () => api.lendBorrow.delete(id),
          // If the server deleted a different transaction than the local legacy guess (or none),
          // bring the guessed row back and remove the server's one.
          onSuccess: (result, ctx) => {
            const serverId = serverPairId(result);
            if (serverId === undefined || serverId === (pairId ?? null)) return;
            if (pairId && !ctx.idle(rowKey("transactions", pairId))) return;
            if (serverId && !ctx.idle(rowKey("transactions", serverId))) return;
            set((st) => {
              let next = st.transactions;
              if (serverId) next = next.filter((t) => t.id !== serverId);
              const guessed = tx?.row as unknown as Transaction | undefined;
              if (guessed && !next.some((t) => t.id === guessed.id)) {
                next = [...next];
                next.splice(Math.min(tx?.idx ?? 0, next.length), 0, guessed);
              }
              return { transactions: next };
            });
          },
          cleanup: () => {
            lb.cleanup();
            tx?.cleanup();
          },
        };
      });
    },

    // ─── Demo data ─────────────────────────────────────────
    loadDemoData: () => {
      // Demo data is for an empty account only; never mix it into the user's own records.
      if (get().transactions.length > 0) return null;

      const data = generateDemoData({ categories: get().categories, existingBudgets: get().budgets });
      // One request for all transactions. The import is optimistic, so a second call (double
      // click) already sees transactions and returns above.
      get().importTransactions(data.transactions);
      // A demo goal can survive a failed import (the import rolls back, the goal does not), so a
      // retry must not add a second one.
      if (!get().savingsGoals.some(isDemoGoal)) get().addSavingsGoal(data.goal);

      // Budgets have no marker column: report the ids this call creates so the caller can remember
      // them. generateDemoData skipped every (category, month) the user already budgets, and
      // setBudget applies synchronously, so these are always new rows.
      const budgetIds: string[] = [];
      for (const b of data.budgets) {
        get().setBudget(b.category, b.amount, b.month);
        const row = get().budgets.find((x) => x.category === b.category && x.month === b.month);
        if (row) budgetIds.push(row.id);
      }
      return { transactions: data.transactions.length, budgetIds };
    },
    removeDemoData: (budgetIds, onSuccess) => {
      const found = selectDemoRows(get(), budgetIds);
      if (found.total === 0) return null;
      // The server accepts at most LIMITS.demoRemoveIds budget and goal ids per request.
      const removed: DemoSelection = {
        transactionIds: found.transactionIds,
        goalIds: found.goalIds.slice(0, LIMITS.demoRemoveIds),
        budgetIds: found.budgetIds.slice(0, LIMITS.demoRemoveIds),
        total: 0,
      };
      removed.total = removed.transactionIds.length + removed.goalIds.length + removed.budgetIds.length;

      const drop: Record<"transactions" | "budgets" | "savingsGoals", Set<string>> = {
        transactions: new Set(removed.transactionIds),
        budgets: new Set(removed.budgetIds),
        savingsGoals: new Set(removed.goalIds),
      };
      const slices = ["transactions", "budgets", "savingsGoals"] as const;

      mutate(() => {
        const before = Object.fromEntries(slices.map((s) => [s, [...rows(s)]])) as Record<
          (typeof slices)[number],
          AnyRow[]
        >;
        return {
          action: "remove demo data",
          bulk: [...slices],
          rows: slices.flatMap((s) => [...drop[s]].map((id) => rowKey(s, id))),
          apply: () => {
            for (const s of slices) putRows(s, rows(s).filter((r) => !drop[s].has(idOf(s, r))));
          },
          // Removed rows come back unless a newer change touched them; rows added since stay.
          rollback: (ctx) => {
            for (const s of slices) rollbackReplace(s, before[s], [], ctx);
          },
          remote: () =>
            api.demoData.remove({
              budgetIds: removed.budgetIds.map(resolveId),
              goalIds: removed.goalIds,
            }),
          onSuccess: () => onSuccess?.(removed),
        };
      });
      return removed;
    },

    // ─── Undo of deletes (T30) ─────────────────────────────
    restoreDeleted: (p) => {
      switch (p.kind) {
        case "transaction":
          restoreRow("transactions", p.row as unknown as AnyRow, p.index, "restore transaction", () =>
            api.transactions.create(p.row)
          );
          return;
        case "category":
          restoreRow("categories", p.row as unknown as AnyRow, p.index, "restore category", () =>
            api.categories.create(p.row)
          );
          return;
        case "budget":
          restoreRow(
            "budgets",
            p.row as unknown as AnyRow,
            p.index,
            "restore budget",
            () => api.budgets.set(p.row.category, p.row.amount, p.row.month, p.row.id),
            // The budget upsert keeps an existing row for the same category+month (and its id).
            (result, ctx) => adoptBudgetIds([[p.row.id, (result as { id?: unknown } | null)?.id]], ctx.idle)
          );
          return;
        case "recurring":
          restoreRow("recurringTransactions", p.row as unknown as AnyRow, p.index, "restore recurring transaction", () =>
            api.recurring.create(p.row)
          );
          return;
        case "goal":
          restoreRow("savingsGoals", p.row as unknown as AnyRow, p.index, "restore savings goal", () =>
            api.savingsGoals.create(p.row)
          );
          return;
        case "asset":
          restoreRow("assets", p.row as unknown as AnyRow, p.index, "restore asset", () => api.assets.create(p.row));
          return;
        case "liability":
          restoreRow("liabilities", p.row as unknown as AnyRow, p.index, "restore liability", () =>
            api.liabilities.create(p.row)
          );
          return;
        case "lendBorrow":
          // Both rows again: the server re-creates the entry and its paired transaction.
          createLendBorrowRows(p.row, p.pairedCategory ?? defaultLendBorrowCategory(), {
            action: "restore lend/borrow entry",
            index: p.index,
            tolerateConflict: true,
          });
          return;
      }
    },
    reassignCategoryAndDelete: (fromId, toId) => {
      const st = get();
      if (fromId === toId) return false;
      if (!st.categories.some((c) => c.id === fromId) || !st.categories.some((c) => c.id === toId)) return false;
      const slices = ["transactions", "recurringTransactions", "savingsGoals", "budgets"] as const;
      mutate(() => {
        const removal = rowRemoval("categories", fromId);
        const before = Object.fromEntries(slices.map((s) => [s, [...rows(s)]])) as Record<
          (typeof slices)[number],
          AnyRow[]
        >;
        const plan = planBudgetReassign(get().budgets, fromId, toId);
        const moving = new Set(plan.moveBudgetIds);
        const dropping = new Set(plan.dropBudgetIds);
        const touchedRows = [
          removal.rk,
          ...before.transactions.filter((r) => r.category === fromId).map((r) => rowKey("transactions", idOf("transactions", r))),
          ...before.recurringTransactions
            .filter((r) => r.category === fromId)
            .map((r) => rowKey("recurringTransactions", idOf("recurringTransactions", r))),
          ...before.savingsGoals.filter((r) => r.category === fromId).map((r) => rowKey("savingsGoals", idOf("savingsGoals", r))),
          ...[...moving, ...dropping].map((id) => rowKey("budgets", id)),
        ];
        const recategorise = (list: AnyRow[]) =>
          list.map((r) => (r.category === fromId ? { ...r, category: toId } : r));
        return {
          action: "move category and delete it",
          keys: [removal.rk, rowKey("categories", toId)],
          bulk: [...slices],
          rows: touchedRows,
          // No notFoundIsSuccess: a 404 means a category is missing, so the move did not happen.
          apply: () => {
            putRows("transactions", recategorise(rows("transactions")));
            putRows("recurringTransactions", recategorise(rows("recurringTransactions")));
            putRows("savingsGoals", recategorise(rows("savingsGoals")));
            putRows(
              "budgets",
              rows("budgets")
                .filter((r) => !dropping.has(idOf("budgets", r)))
                .map((r) => (moving.has(idOf("budgets", r)) ? { ...r, category: toId } : r))
            );
            removal.apply();
          },
          // Rows come back unless a newer change touched them; rows added since stay.
          rollback: (ctx) => {
            for (const s of slices) rollbackReplace(s, before[s], [], ctx);
            removal.rollback();
          },
          remote: () => api.categories.reassign(fromId, toId),
          cleanup: removal.cleanup,
        };
      });
      return true;
    },

    // ─── Settings ──────────────────────────────────────────
    settings: DEFAULT_SETTINGS,
    setTheme: (theme) => {
      mutate(() => ({
        action: "save theme",
        keys: [rowKey("settings", "main")],
        cells: settingCells(["theme"]),
        apply: () => set((state) => ({ settings: { ...state.settings, theme } })),
        remote: () => api.settings.update({ theme }),
      }));
    },
    setCurrency: (currency) => {
      mutate(() => ({
        action: "save currency",
        keys: [rowKey("settings", "main")],
        cells: settingCells(["currency"]),
        apply: () => set((state) => ({ settings: { ...state.settings, currency } })),
        remote: () => api.settings.update({ currency }),
      }));
    },
    resetSettings: () => {
      mutate(() => ({
        action: "reset settings",
        keys: [rowKey("settings", "main")],
        cells: settingCells(Object.keys(DEFAULT_SETTINGS)),
        apply: () => set({ settings: DEFAULT_SETTINGS }),
        remote: () => api.settings.update(DEFAULT_SETTINGS),
      }));
    },

    // ─── Reset All ─────────────────────────────────────────
    resetAll: () => {
      mutate(() => {
        const state = get();
        const before = Object.fromEntries(LIST_SLICES.map((s) => [s, [...rows(s)]])) as Record<
          ListSlice,
          AnyRow[]
        >;
        const applied = Object.fromEntries(LIST_SLICES.map((s) => [s, [] as AnyRow[]])) as Record<
          ListSlice,
          AnyRow[]
        >;
        applied.categories = DEFAULT_CATEGORIES as unknown as AnyRow[];
        const touchedRows = LIST_SLICES.flatMap((s) =>
          [...before[s], ...applied[s]].map((r) => rowKey(s, idOf(s, r)))
        );
        return {
          action: "reset all data",
          bulk: [...LIST_SLICES, "merchantMap", "settings", "aiSummary"],
          rows: touchedRows,
          cells: [
            ...Object.keys(state.merchantMap).map(merchantCell),
            ...settingCells(Object.keys(DEFAULT_SETTINGS)),
            aiSummaryCell,
          ],
          apply: () =>
            set({
              transactions: [],
              categories: DEFAULT_CATEGORIES,
              budgets: [],
              recurringTransactions: [],
              savingsGoals: [],
              assets: [],
              liabilities: [],
              netWorthSnapshots: [],
              merchantMap: {},
              aiSummary: null,
              lendBorrowTransactions: [],
              settings: DEFAULT_SETTINGS,
            }),
          rollback: (ctx) => {
            for (const s of LIST_SLICES) rollbackReplace(s, before[s], applied[s], ctx);
          },
          remote: () => api.resetAll(),
        };
      });
    },
    };
  }
);
