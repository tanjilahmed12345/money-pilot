import type {
  Transaction,
  Category,
  Budget,
  RecurringTransaction,
  SavingsGoal,
  Asset,
  Liability,
  NetWorthSnapshot,
  Settings,
  LendBorrowTransaction,
} from "@/types";

import { ApiError } from "@/lib/api-error";

export { ApiError } from "@/lib/api-error";

const BASE = "/api";

// A hung request would block every later write to the same row (the store serialises them),
// so give up after a minute. The abort surfaces as a network-style failure with a Retry.
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * A signal that aborts after `ms`. AbortSignal.timeout is missing on older Safari/iOS (< 16) and
 * some Android WebViews, so fall back to an AbortController plus setTimeout; `clear` cancels that
 * timer once the request is done so no timer outlives it.
 */
function timeoutSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(ms), clear: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const { signal, clear } = timeoutSignal(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE}${url}`, {
      headers: { "Content-Type": "application/json" },
      signal,
      ...init,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new ApiError(res.status, typeof err.error === "string" ? err.error : undefined);
    }
    return await res.json();
  } finally {
    clear();
  }
}

// ─── Bulk Data (hydration) ─────────────────────────────────

export interface AllData {
  transactions: Transaction[];
  categories: Category[];
  budgets: Budget[];
  recurringTransactions: RecurringTransaction[];
  savingsGoals: SavingsGoal[];
  assets: Asset[];
  liabilities: Liability[];
  netWorthSnapshots: NetWorthSnapshot[];
  merchantMap: Record<string, string>;
  settings: Settings;
  aiSummary: { text: string; generatedAt: string; transactionCount: number } | null;
  lendBorrowTransactions: LendBorrowTransaction[];
}

/** Response of POST /api/recurring/apply. */
export interface RecurringApplyResult {
  /** Transactions for the occurrences handled (including ones a concurrent call created). */
  transactions: Transaction[];
  /** The recurring items as they are now (advanced nextDueDate). */
  recurring: RecurringTransaction[];
  /** Transactions this call created. */
  applied: number;
  /** Ids of items with more overdue occurrences than one call applies. */
  truncated: string[];
  /** Ids of items left untouched because an occurrence id is taken by another account's row. */
  skipped: string[];
}

export const api = {
  // ─── Hydration ────────────────────────────────────────────
  fetchAll: () => request<AllData>("/data"),

  // ─── Transactions ─────────────────────────────────────────
  transactions: {
    list: () => request<Transaction[]>("/transactions"),
    create: (data: Transaction) =>
      request<Transaction>("/transactions", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<Transaction>) =>
      request<Transaction>(`/transactions/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      request(`/transactions/${id}`, { method: "DELETE" }),
    clear: () => request("/transactions", { method: "DELETE" }),
    // The server rejects unknown keys. Rows may be raw DB rows (e.g. from an exported JSON
    // file) carrying userId/createdAt/updatedAt, so send only the writable fields, and
    // clamp free-text lengths to the server limits (CSV descriptions can be long).
    import: (transactions: Transaction[]) =>
      request<{ count: number }>("/transactions/import", {
        method: "POST",
        body: JSON.stringify(
          transactions.map((t) => ({
            id: t.id,
            title: typeof t.title === "string" ? t.title.trim().slice(0, 200) : t.title,
            amount: t.amount,
            type: t.type,
            category: t.category,
            date: t.date,
            notes: typeof t.notes === "string" ? t.notes.trim().slice(0, 2000) : t.notes,
          }))
        ),
      }),
  },

  // ─── Categories ───────────────────────────────────────────
  categories: {
    list: () => request<Category[]>("/categories"),
    create: (data: Category) =>
      request<Category>("/categories", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<Category>) =>
      request<Category>(`/categories/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      request(`/categories/${id}`, { method: "DELETE" }),
    reset: () =>
      request<Category[]>("/categories/reset", { method: "POST" }),
    /** Moves every transaction, budget, recurring item and savings goal of `id` to `toId`, then deletes `id` (atomic). */
    reassign: (id: string, toId: string) =>
      request<{ transactions: number; recurring: number; goals: number; budgetsMoved: number; budgetsDropped: number }>(
        `/categories/${id}/reassign`,
        { method: "POST", body: JSON.stringify({ toId }) }
      ),
  },

  // ─── Budgets ──────────────────────────────────────────────
  budgets: {
    list: () => request<Budget[]>("/budgets"),
    // `id` is the client-generated row id; the server uses it only when the upsert creates.
    set: (category: string, amount: number, month: string, id?: string) =>
      request<Budget>("/budgets", {
        method: "POST",
        body: JSON.stringify({ id, category, amount, month }),
      }),
    delete: (id: string) =>
      request(`/budgets/${id}`, { method: "DELETE" }),
    clear: () => request("/budgets", { method: "DELETE" }),
  },

  // ─── Recurring Transactions ───────────────────────────────
  recurring: {
    list: () => request<RecurringTransaction[]>("/recurring"),
    create: (data: RecurringTransaction) =>
      request<RecurringTransaction>("/recurring", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<RecurringTransaction>) =>
      request<RecurringTransaction>(`/recurring/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      request(`/recurring/${id}`, { method: "DELETE" }),
    /**
     * Server-side apply of due recurring items (idempotent). Without `forceId` it catches
     * up every overdue period; with `forceId` it applies that item's next occurrence now.
     */
    apply: (body: { today: string; forceId?: string; dueDate?: string }) =>
      request<RecurringApplyResult>("/recurring/apply", {
        method: "POST",
        body: JSON.stringify(body),
      }),
  },

  // ─── Savings Goals ────────────────────────────────────────
  savingsGoals: {
    list: () => request<SavingsGoal[]>("/savings-goals"),
    create: (data: SavingsGoal) =>
      request<SavingsGoal>("/savings-goals", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<SavingsGoal>) =>
      request<SavingsGoal>(`/savings-goals/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      request(`/savings-goals/${id}`, { method: "DELETE" }),
    // Atomic server-side increment (clamped at 0); returns the goal with its new savedAmount.
    adjust: (id: string, delta: number) =>
      request<SavingsGoal>(`/savings-goals/${id}/adjust`, {
        method: "POST",
        body: JSON.stringify({ delta }),
      }),
  },

  // ─── Demo data ────────────────────────────────────────────
  demoData: {
    /** Deletes the user's demo transactions (by notes marker) plus the named budgets and demo goals. */
    remove: (body: { budgetIds: string[]; goalIds: string[] }) =>
      request<{ transactions: number; budgets: number; goals: number }>("/demo-data/remove", {
        method: "POST",
        body: JSON.stringify(body),
      }),
  },

  // ─── Assets ───────────────────────────────────────────────
  assets: {
    list: () => request<Asset[]>("/assets"),
    create: (data: Asset) =>
      request<Asset>("/assets", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<Asset>) =>
      request<Asset>(`/assets/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      request(`/assets/${id}`, { method: "DELETE" }),
  },

  // ─── Liabilities ──────────────────────────────────────────
  liabilities: {
    list: () => request<Liability[]>("/liabilities"),
    create: (data: Liability) =>
      request<Liability>("/liabilities", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<Liability>) =>
      request<Liability>(`/liabilities/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      request(`/liabilities/${id}`, { method: "DELETE" }),
  },

  // ─── Net Worth Snapshots ──────────────────────────────────
  netWorthSnapshots: {
    list: () => request<NetWorthSnapshot[]>("/net-worth-snapshots"),
    take: (data: { month: string; assets: number; liabilities: number; netWorth: number }) =>
      request<NetWorthSnapshot>("/net-worth-snapshots", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    /** Create this month's snapshot if the server has none yet. Never overwrites. */
    ensure: (month: string) =>
      request<{ created: boolean; snapshot: NetWorthSnapshot | null }>(
        `/net-worth-snapshots/ensure?month=${encodeURIComponent(month)}`,
        { method: "POST" }
      ),
  },

  // ─── Merchant Map ─────────────────────────────────────────
  merchantMap: {
    list: () => request<Record<string, string>>("/merchant-map"),
    set: (merchant: string, categoryId: string) =>
      request("/merchant-map", {
        method: "POST",
        body: JSON.stringify({ merchant, categoryId }),
      }),
    delete: (merchant: string) =>
      request("/merchant-map", {
        method: "DELETE",
        body: JSON.stringify({ merchant }),
      }),
  },

  // ─── Settings ─────────────────────────────────────────────
  settings: {
    get: () => request<Settings>("/settings"),
    update: (data: Partial<Settings>) =>
      request<Settings>("/settings", {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
  },

  // ─── AI Summary ───────────────────────────────────────────
  aiSummary: {
    get: () => request<{ text: string; generatedAt: string; transactionCount: number } | null>("/ai-summary"),
    save: (data: { text: string; generatedAt: string; transactionCount: number }) =>
      request("/ai-summary", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    clear: () => request("/ai-summary", { method: "DELETE" }),
  },

  // ─── Lend & Borrow ────────────────────────────────────────
  lendBorrow: {
    list: () => request<LendBorrowTransaction[]>("/lend-borrow"),
    // `category` is the category of the paired transaction the server creates/updates with the entry.
    create: (data: LendBorrowTransaction & { category?: string }) =>
      request<LendBorrowTransaction>("/lend-borrow", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<LendBorrowTransaction> & { category?: string }) =>
      request<LendBorrowTransaction>(`/lend-borrow/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      request(`/lend-borrow/${id}`, { method: "DELETE" }),
  },

  // ─── Reset ────────────────────────────────────────────────
  resetAll: () => request("/reset", { method: "POST" }),
};
