/**
 * T10 client-compatibility suite.
 *
 * Drives the REAL Zustand store (src/store/index.ts) and the REAL client (src/lib/api.ts).
 * The global `fetch` is replaced by a dispatcher that forwards every request to the REAL Next
 * route handlers (with auth and prisma mocked), so each payload the client really sends is
 * validated by the real zod schema through the real route. Any 4xx/5xx for a legitimate
 * payload fails the test.
 *
 * Page-level payload construction (form handlers inside React components) cannot be executed
 * in a node test; those bodies are copied verbatim from the page source (file:line noted) and
 * fed through the real store action that the page calls.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };

const mocks = vi.hoisted(() => {
  const calls: { model: string; op: string; arg: unknown }[] = [];
  const prisma: object = new Proxy(
    {},
    {
      get(_t, model: string) {
        // Interactive transactions (lend-borrow, T22) run on the same proxy.
        // The array form (demo-data removal) runs its operations; the function form gets the proxy.
        if (model === "$transaction")
          return async (fn: unknown) => (Array.isArray(fn) ? Promise.all(fn) : (fn as (tx: unknown) => unknown)(prisma));
        return new Proxy(
          {},
          {
            get(_m, op: string) {
              return async (arg: unknown) => {
                calls.push({ model, op, arg });
                if (op === "createMany") return { count: ((arg as { data: unknown[] }).data ?? []).length };
                if (op === "updateMany" || op === "deleteMany") return { count: 1 };
                if (op === "findMany") return [];
                // A created row comes back as written (the lend-borrow route builds the pair from it).
                if (op === "create") return { method: "cash", note: "", ...(arg as { data: object }).data };
                return {};
              };
            },
          }
        );
      },
    }
  );
  return { requireAuth: vi.fn(), prisma, calls };
});

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

// Papa.parse(File) needs FileReader, which Node lacks (same shim as csv-import.test.ts).
vi.mock("papaparse", async () => {
  const actual = (await vi.importActual("papaparse")) as { default: typeof import("papaparse") };
  const real = actual.default;
  return {
    default: {
      ...real,
      parse: (input: File, config: Record<string, unknown>) => {
        input.text().then((text) => real.parse(text, config as never));
      },
    },
  };
});

import * as txRoute from "@/app/api/transactions/route";
import * as txIdRoute from "@/app/api/transactions/[id]/route";
import * as txImportRoute from "@/app/api/transactions/import/route";
import * as catRoute from "@/app/api/categories/route";
import * as catIdRoute from "@/app/api/categories/[id]/route";
import * as catReassignRoute from "@/app/api/categories/[id]/reassign/route";
import * as budgetRoute from "@/app/api/budgets/route";
import * as budgetIdRoute from "@/app/api/budgets/[id]/route";
import * as recRoute from "@/app/api/recurring/route";
import * as recIdRoute from "@/app/api/recurring/[id]/route";
import * as goalRoute from "@/app/api/savings-goals/route";
import * as goalIdRoute from "@/app/api/savings-goals/[id]/route";
import * as goalAdjustRoute from "@/app/api/savings-goals/[id]/adjust/route";
import * as assetRoute from "@/app/api/assets/route";
import * as assetIdRoute from "@/app/api/assets/[id]/route";
import * as liabRoute from "@/app/api/liabilities/route";
import * as liabIdRoute from "@/app/api/liabilities/[id]/route";
import * as lbRoute from "@/app/api/lend-borrow/route";
import * as lbIdRoute from "@/app/api/lend-borrow/[id]/route";
import * as nwRoute from "@/app/api/net-worth-snapshots/route";
import * as nwEnsureRoute from "@/app/api/net-worth-snapshots/ensure/route";
import * as mmRoute from "@/app/api/merchant-map/route";
import * as settingsRoute from "@/app/api/settings/route";
import * as aiRoute from "@/app/api/ai-summary/route";
import * as spendRoute from "@/app/api/spending-summary/route";
import * as catMerchRoute from "@/app/api/categorize-merchant/route";
import * as demoRemoveRoute from "@/app/api/demo-data/remove/route";

import { useStore } from "@/store";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { api } from "@/lib/api";
import { pairedTransactionId } from "@/lib/lend-borrow-pair";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import { calcNextDueDate, advanceDueDate } from "@/lib/recurring";
import { parseCsv, csvRowsToTransactions } from "@/lib/csv-import";
import { todayLocal, getCurrentMonth } from "@/utils";
import type { Transaction, RecurringTransaction, SavingsGoal, Category } from "@/types";

// ─── fetch -> real route dispatcher ────────────────────────

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response> | Response;
type Mod = Partial<Record<"GET" | "POST" | "PATCH" | "DELETE", Handler>>;

const ROUTES: [RegExp, Mod, boolean][] = [
  [/^\/api\/transactions\/import$/, txImportRoute as Mod, false],
  [/^\/api\/transactions\/([^/]+)$/, txIdRoute as Mod, true],
  [/^\/api\/transactions$/, txRoute as Mod, false],
  [/^\/api\/categories\/([^/]+)\/reassign$/, catReassignRoute as Mod, true],
  [/^\/api\/categories\/([^/]+)$/, catIdRoute as Mod, true],
  [/^\/api\/categories$/, catRoute as Mod, false],
  [/^\/api\/budgets\/([^/]+)$/, budgetIdRoute as Mod, true],
  [/^\/api\/budgets$/, budgetRoute as Mod, false],
  [/^\/api\/recurring\/([^/]+)$/, recIdRoute as Mod, true],
  [/^\/api\/recurring$/, recRoute as Mod, false],
  [/^\/api\/savings-goals\/([^/]+)\/adjust$/, goalAdjustRoute as Mod, true],
  [/^\/api\/savings-goals\/([^/]+)$/, goalIdRoute as Mod, true],
  [/^\/api\/savings-goals$/, goalRoute as Mod, false],
  [/^\/api\/assets\/([^/]+)$/, assetIdRoute as Mod, true],
  [/^\/api\/assets$/, assetRoute as Mod, false],
  [/^\/api\/liabilities\/([^/]+)$/, liabIdRoute as Mod, true],
  [/^\/api\/liabilities$/, liabRoute as Mod, false],
  [/^\/api\/lend-borrow\/([^/]+)$/, lbIdRoute as Mod, true],
  [/^\/api\/lend-borrow$/, lbRoute as Mod, false],
  [/^\/api\/net-worth-snapshots\/ensure(\?.*)?$/, nwEnsureRoute as Mod, false],
  [/^\/api\/net-worth-snapshots$/, nwRoute as Mod, false],
  [/^\/api\/merchant-map$/, mmRoute as Mod, false],
  [/^\/api\/settings$/, settingsRoute as Mod, false],
  [/^\/api\/ai-summary$/, aiRoute as Mod, false],
  [/^\/api\/spending-summary$/, spendRoute as Mod, false],
  [/^\/api\/categorize-merchant$/, catMerchRoute as Mod, false],
  [/^\/api\/demo-data\/remove$/, demoRemoveRoute as Mod, false],
];

interface Captured {
  method: string;
  url: string;
  body: unknown;
  status: number;
  resBody: unknown;
}
let captured: Captured[] = [];
let pending: Promise<unknown>[] = [];

async function dispatch(url: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const route = ROUTES.find(([re]) => re.test(url));
  if (!route) throw new Error(`No route mapped for ${method} ${url}`);
  const [re, mod, hasId] = route;
  const handler = mod[method as keyof Mod];
  if (!handler) throw new Error(`No ${method} handler for ${url}`);
  const id = hasId ? decodeURIComponent(re.exec(url)![1]) : "";
  const req = new NextRequest(`http://localhost${url}`, {
    method,
    body: init.body as string | undefined,
    headers: init.headers as HeadersInit,
  });
  const res = await handler(req, { params: Promise.resolve({ id }) });
  const clone = res.clone();
  captured.push({
    method,
    url,
    body: init.body ? JSON.parse(init.body as string) : undefined,
    status: res.status,
    resBody: await clone.json().catch(() => null),
  });
  return res;
}

function fakeFetch(input: string | URL | Request, init?: RequestInit) {
  const p = dispatch(String(input), init);
  pending.push(p.catch(() => undefined));
  return p;
}

/** Wait for every queued store mutation (and its request), then return what was sent. */
async function settle(): Promise<Captured[]> {
  await flushMutations();
  while (pending.length) {
    const batch = pending;
    pending = [];
    await Promise.all(batch);
  }
  return captured;
}

function expectAllAccepted(list: Captured[], expectedCount?: number) {
  if (expectedCount !== undefined) expect(list).toHaveLength(expectedCount);
  expect(list.length).toBeGreaterThan(0);
  for (const c of list) {
    expect(
      c.status,
      `${c.method} ${c.url} rejected with ${c.status}: ${JSON.stringify(c.resBody)} for body ${JSON.stringify(c.body)}`
    ).toBeLessThan(300);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function resetStore() {
  useStore.setState({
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
  });
}

const store = () => useStore.getState();

async function clearSent() {
  await settle();
  captured = [];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  captured = [];
  pending = [];
  resetMutationState();
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
  vi.stubGlobal("fetch", fakeFetch);
  resetStore();
});

const txForm = {
  // TransactionForm.tsx:171
  title: "Pathao Food - Lunch",
  amount: 280,
  type: "expense" as const,
  category: "cat-food",
  date: "2026-03-03",
  notes: "",
};

// ─── Transactions ──────────────────────────────────────────

describe("client payloads: transactions", () => {
  it("add (TransactionForm) sends a client uuid id and passes", async () => {
    store().addTransaction(txForm);
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect((sent[0].body as { id: string }).id).toMatch(UUID_RE);
    const create = mocks.calls.find((c) => c.model === "transaction" && c.op === "create")!;
    expect((create.arg as { data: { userId: string } }).data.userId).toBe("user-me");
  });

  it.each(["income", "expense", "transfer"] as const)("add with type %s passes", async (type) => {
    store().addTransaction({ ...txForm, type });
    expectAllAccepted(await settle(), 1);
  });

  it("add with a decimal amount, notes and a unicode title passes", async () => {
    store().addTransaction({ ...txForm, title: "চা ☕ দোকান", amount: 12.5, notes: "পাঁচ টাকা" });
    expectAllAccepted(await settle(), 1);
  });

  it("add with a default cat-* category and with a uuid category passes", async () => {
    store().addTransaction({ ...txForm, category: "cat-others" });
    store().addTransaction({ ...txForm, category: crypto.randomUUID() });
    expectAllAccepted(await settle(), 2);
  });

  it("edit (full form payload, TransactionForm.tsx:188) passes", async () => {
    store().addTransaction(txForm);
    const id = store().transactions[0].id;
    await clearSent();
    store().updateTransaction(id, {
      title: "Edited",
      amount: 300,
      type: "expense",
      category: "cat-transport",
      date: "2026-03-04",
      notes: "n",
    });
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].url).toBe(`/api/transactions/${id}`);
  });

  it("toggle type (partial update) passes", async () => {
    store().addTransaction(txForm);
    const id = store().transactions[0].id;
    await clearSent();
    store().updateTransaction(id, { type: "income" });
    expectAllAccepted(await settle(), 1);
  });

  it("duplicate (TransactionList.tsx:49) sends a fresh id and passes", async () => {
    store().addTransaction(txForm);
    const t = store().transactions[0];
    await clearSent();
    // verbatim from duplicateTransaction
    store().addTransaction({
      title: t.title,
      amount: t.amount,
      type: t.type,
      category: t.category,
      date: todayLocal(),
      notes: t.notes,
    });
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect((sent[0].body as { id: string }).id).not.toBe(t.id);
  });

  it("recurring-applied transaction (recurring page) passes", async () => {
    store().addTransaction({
      title: "Netflix",
      amount: 9.99,
      type: "expense",
      category: "cat-entertainment",
      date: todayLocal(),
      notes: "Auto-recurring transaction",
    });
    expectAllAccepted(await settle(), 1);
  });

  it("delete and clear pass", async () => {
    store().addTransaction(txForm);
    const id = store().transactions[0].id;
    await clearSent();
    store().deleteTransaction(id);
    store().clearTransactions();
    expectAllAccepted(await settle(), 2);
  });
});

// ─── Categories ────────────────────────────────────────────

describe("client payloads: categories", () => {
  it("add from Settings (settings/page.tsx:83) passes", async () => {
    store().addCategory({ name: "Pets", color: "#3b82f6", icon: "🐶" });
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect((sent[0].body as { id: string }).id).toMatch(UUID_RE);
  });

  it("add from TransactionForm inline creator (PRESET_COLORS, DEFAULT_ICON) passes", async () => {
    for (const color of [
      "#f97316", "#ef4444", "#ec4899", "#a855f7", "#6366f1", "#3b82f6",
      "#06b6d4", "#14b8a6", "#22c55e", "#84cc16", "#eab308", "#6b7280",
    ]) {
      store().addCategory({ name: "X", icon: "📁", color });
    }
    expectAllAccepted(await settle(), 12);
  });

  it("edit and delete of EVERY default cat-* id pass", async () => {
    for (const c of DEFAULT_CATEGORIES) {
      store().updateCategory(c.id, { name: c.name + "2", color: c.color, icon: c.icon });
      store().deleteCategory(c.id);
    }
    const sent = await settle();
    expectAllAccepted(sent, DEFAULT_CATEGORIES.length * 2);
    expect(sent.some((c) => c.url === "/api/categories/cat-food")).toBe(true);
  });

  it("creating a category with a default cat-* id passes (reset/seed compatibility)", async () => {
    for (const c of DEFAULT_CATEGORIES) {
      const sent = await dispatch("/api/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(c),
      });
      expect(sent.status, c.id).toBe(201);
    }
  });

  it("the move-and-delete body from api.categories.reassign passes validation for every default target (T30)", async () => {
    // The mocked database is empty, so a valid request ends at 404 (categories not found), never 400.
    for (const c of DEFAULT_CATEGORIES) {
      const r = await dispatch("/api/categories/cat-pets/reassign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toId: c.id }),
      });
      expect(r.status, c.id).toBe(404);
    }
  });

  it("the store's move-and-delete with a linked savings goal sends ONE reassign request with only { toId } (T39)", async () => {
    const custom = { id: "cat-pets", name: "Pets", color: "#ff0000", icon: "P" };
    useStore.setState({
      categories: [...DEFAULT_CATEGORIES, custom],
      savingsGoals: [
        { id: "3b241101-e2bb-4255-8caf-4136c566a901", name: "Trip", targetAmount: 1000, savedAmount: 0, color: "#3b82f6", icon: "T", deadline: "2026-12-31", category: custom.id },
      ],
    });
    expect(store().reassignCategoryAndDelete(custom.id, "cat-others")).toBe(true);
    expect(store().savingsGoals[0].category).toBe("cat-others");
    const sent = await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("/api/categories/cat-pets/reassign");
    expect(sent[0].body).toEqual({ toId: "cat-others" });
    // The mocked database holds no categories, so the route answers 404 (never 400) and the
    // optimistic change, goal link included, is rolled back.
    expect(sent[0].status).toBe(404);
    expect(store().savingsGoals[0].category).toBe(custom.id);
    expect(store().categories.some((c) => c.id === custom.id)).toBe(true);
  });

  it("every DEFAULT_CATEGORIES colour/icon is accepted", async () => {
    for (const c of DEFAULT_CATEGORIES) {
      const r = await dispatch(`/api/categories/${c.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: c.name, color: c.color, icon: c.icon }),
      });
      expect(r.status, c.id).toBe(200);
    }
  });
});

// ─── Recurring ─────────────────────────────────────────────

describe("client payloads: recurring", () => {
  const form = (over: Partial<RecurringTransaction> = {}) => {
    // verbatim from recurring/page.tsx:147-153
    const frequency = (over.frequency ?? "monthly") as RecurringTransaction["frequency"];
    const startDate = over.startDate ?? todayLocal();
    return {
      title: "Rent",
      amount: 15000,
      type: "expense" as const,
      category: "cat-bills",
      notes: "",
      frequency,
      startDate,
      tag: "bill" as const,
      nextDueDate: calcNextDueDate(frequency, startDate),
      paused: false,
      ...over,
    };
  };

  it.each(["daily", "weekly", "monthly", "yearly"] as const)("create (page form) frequency %s passes", async (frequency) => {
    store().addRecurring(form({ frequency }));
    expectAllAccepted(await settle(), 1);
  });

  it.each(["subscription", "bill", "income", "other"] as const)("create with tag %s passes", async (tag) => {
    store().addRecurring(form({ tag }));
    expectAllAccepted(await settle(), 1);
  });

  it("create from TransactionForm (no startDate/nextDueDate/tag, TransactionForm.tsx:195) passes", async () => {
    store().addRecurring({
      title: "Gym",
      amount: 50,
      type: "expense",
      category: "cat-health",
      notes: "",
      frequency: "monthly",
    });
    expectAllAccepted(await settle(), 1);
  });

  it("edit (page form) passes", async () => {
    store().addRecurring(form());
    const id = store().recurringTransactions[0].id;
    await clearSent();
    store().updateRecurring(id, form({ title: "Rent 2", paused: true }));
    expectAllAccepted(await settle(), 1);
  });

  it("pause and resume (recurring/page.tsx:102) pass", async () => {
    store().addRecurring(form());
    const r = store().recurringTransactions[0];
    await clearSent();
    store().updateRecurring(r.id, { paused: !r.paused });
    store().updateRecurring(r.id, { paused: r.paused });
    const sent = await settle();
    expectAllAccepted(sent, 2);
    expect(sent[0].body).toEqual({ paused: true });
  });

  it("apply-now updates nextDueDate and adds a transaction (recurring/page.tsx:106-117) passes", async () => {
    store().addRecurring(form({ startDate: "2025-01-31" }));
    const r = store().recurringTransactions[0];
    await clearSent();
    const nextDue = r.nextDueDate!;
    store().addTransaction({
      title: r.title,
      amount: r.amount,
      type: r.type,
      category: r.category,
      date: todayLocal(),
      notes: r.notes ? `${r.notes} (recurring)` : "Recurring transaction",
    });
    store().updateRecurring(r.id, { nextDueDate: advanceDueDate(r.frequency, nextDue, r.startDate) });
    const sent = await settle();
    expectAllAccepted(sent, 2);
    expect(sent[1].body).toEqual({ nextDueDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });

  it.each(["daily", "weekly", "monthly", "yearly"] as const)("advanceDueDate output (%s) is a schema-valid date", async (f) => {
    store().addRecurring(form({ frequency: f, startDate: "2024-02-29" }));
    const r = store().recurringTransactions[0];
    await clearSent();
    store().updateRecurring(r.id, { nextDueDate: advanceDueDate(f, "2024-02-29", "2024-02-29") });
    expectAllAccepted(await settle(), 1);
  });

  it("delete passes", async () => {
    store().addRecurring(form());
    const id = store().recurringTransactions[0].id;
    await clearSent();
    store().deleteRecurring(id);
    expectAllAccepted(await settle(), 1);
  });
});

// ─── Goals ─────────────────────────────────────────────────

describe("client payloads: savings goals", () => {
  // goals/page.tsx:125-133
  const goalForm = (over: Record<string, unknown> = {}) => ({
    name: "Trip",
    targetAmount: 50000,
    savedAmount: 0,
    icon: "🏖️",
    color: "#3b82f6",
    deadline: "",
    category: undefined as string | undefined,
    ...over,
  });

  it("create with an empty deadline and no category passes", async () => {
    store().addSavingsGoal(goalForm() as Omit<SavingsGoal, "id">);
    expectAllAccepted(await settle(), 1);
  });

  it("create with a deadline and a linked category passes", async () => {
    store().addSavingsGoal(goalForm({ deadline: "2026-12-31", category: "cat-others" }) as Omit<SavingsGoal, "id">);
    expectAllAccepted(await settle(), 1);
  });

  it("create with a linked uuid category passes", async () => {
    store().addSavingsGoal(goalForm({ category: crypto.randomUUID() }) as Omit<SavingsGoal, "id">);
    expectAllAccepted(await settle(), 1);
  });

  it("add funds sends only a delta and passes", async () => {
    store().addSavingsGoal(goalForm({ savedAmount: 100 }) as Omit<SavingsGoal, "id">);
    const g = store().savingsGoals[0];
    await clearSent();
    store().addToSavings(g.id, 250.5);
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].url).toBe(`/api/savings-goals/${g.id}/adjust`);
    expect(sent[0].body).toEqual({ delta: 250.5 });
  });

  it("withdraw (including the clamp to 0) passes", async () => {
    store().addSavingsGoal(goalForm({ savedAmount: 100 }) as Omit<SavingsGoal, "id">);
    const g = store().savingsGoals[0];
    await clearSent();
    store().withdrawFromSavings(g.id, 40);
    store().withdrawFromSavings(g.id, 10_000);
    const sent = await settle();
    expectAllAccepted(sent, 2);
    // The client sends the requested delta; the server does the clamping.
    expect(sent.map((c) => c.body)).toEqual([{ delta: -40 }, { delta: -10_000 }]);
    expect(store().savingsGoals[0].savedAmount).toBe(0);
  });

  it("edit (full form payload, goals/page.tsx:135) passes", async () => {
    store().addSavingsGoal(goalForm({ savedAmount: 10, category: "cat-others" }) as Omit<SavingsGoal, "id">);
    const g = store().savingsGoals[0];
    await clearSent();
    store().updateSavingsGoal(g.id, goalForm({ name: "Trip 2", savedAmount: 10, deadline: "2027-01-01", category: "cat-others" }) as Partial<SavingsGoal>);
    expectAllAccepted(await settle(), 1);
  });

  it("unlink category (category: undefined is dropped by JSON.stringify) passes with a non-empty body", async () => {
    store().addSavingsGoal(goalForm({ category: "cat-others" }) as Omit<SavingsGoal, "id">);
    const g = store().savingsGoals[0];
    await clearSent();
    store().updateSavingsGoal(g.id, goalForm({ savedAmount: g.savedAmount, category: undefined }) as Partial<SavingsGoal>);
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].body).not.toHaveProperty("category");
  });

  it("explicit category: null (an unlink that would actually persist) passes", async () => {
    const r = await dispatch("/api/savings-goals/g1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: null }),
    });
    expect(r.status).toBe(200);
  });

  it("edit of a hydrated goal that is fully saved (saved > target) passes", async () => {
    store().addSavingsGoal(goalForm({ savedAmount: 60000 }) as Omit<SavingsGoal, "id">);
    expectAllAccepted(await settle(), 1);
  });
});

// ─── Assets & liabilities ──────────────────────────────────

describe("client payloads: assets and liabilities", () => {
  const ASSET_ICONS = { bank: "🏦", investment: "📈", property: "🏠", cash: "💵", other: "📦" } as const;
  const LIABILITY_ICONS = { loan: "📋", credit_card: "💳", mortgage: "🏠", other: "📦" } as const;

  it.each(Object.keys(ASSET_ICONS) as (keyof typeof ASSET_ICONS)[])("asset type %s add and edit pass", async (type) => {
    store().addAsset({ name: "A", amount: 1000, type, icon: ASSET_ICONS[type] });
    const id = store().assets[0].id;
    await clearSent();
    store().updateAsset(id, { name: "A2", amount: 2000, type, icon: ASSET_ICONS[type] });
    store().deleteAsset(id);
    expectAllAccepted(await settle(), 2);
  });

  it.each(Object.keys(LIABILITY_ICONS) as (keyof typeof LIABILITY_ICONS)[])("liability type %s add and edit pass", async (type) => {
    store().addLiability({ name: "L", amount: 1000, type, icon: LIABILITY_ICONS[type] });
    const id = store().liabilities[0].id;
    mocks.calls.length = 0;
    store().updateLiability(id, { name: "L2", amount: 2000, type, icon: LIABILITY_ICONS[type] });
    expectAllAccepted(await settle());
    const up = mocks.calls.find((c) => c.model === "liability" && c.op === "update")!;
    // "other" must reach Prisma as its enum key
    expect((up.arg as { data: { type: string } }).data.type).toBe(type === "other" ? "other_liability" : type);
  });

  it("liability type 'other' create reaches Prisma as other_liability", async () => {
    store().addLiability({ name: "Misc", amount: 5, type: "other", icon: "📦" });
    expectAllAccepted(await settle(), 1);
    const cr = mocks.calls.find((c) => c.model === "liability" && c.op === "create")!;
    expect((cr.arg as { data: { type: string } }).data.type).toBe("other_liability");
  });

  it("editing a liability read back as other_liability (T25 quirk) still passes", async () => {
    // hydrated row type -> openEditLiability -> setLiabilityType -> payload
    useStore.setState({ liabilities: [{ id: crypto.randomUUID(), name: "Misc", amount: 5, type: "other_liability" as never, icon: "📦" }] });
    const l = store().liabilities[0];
    store().updateLiability(l.id, { name: "Misc", amount: 6, type: l.type, icon: "📦" });
    expectAllAccepted(await settle(), 1);
  });

  it("asset/liability with amount 0 (zeroed account) passes", async () => {
    store().addAsset({ name: "A", amount: 0, type: "cash", icon: "💵" });
    store().updateLiability("x", { amount: 0 });
    expectAllAccepted(await settle(), 2);
  });
});

// ─── Lend & borrow ─────────────────────────────────────────

describe("client payloads: lend-borrow", () => {
  // lend-borrow/page.tsx:134-141
  const lb = (over = {}) => ({
    person: "Rahim",
    amount: 500,
    type: "lent" as const,
    method: "bKash",
    date: "2026-03-10",
    note: "",
    ...over,
  });

  it.each(["lent", "borrowed"] as const)("add type %s passes", async (type) => {
    store().addLendBorrow(lb({ type }));
    expectAllAccepted(await settle(), 1);
  });

  it("custom 'Other' method and a note pass", async () => {
    store().addLendBorrow(lb({ method: "Hand cash", note: "for rent" }));
    expectAllAccepted(await settle(), 1);
  });

  // T22: the page no longer creates the paired transaction; the store adds it optimistically and
  // the server writes it in the same database transaction (ONE request, deterministic id).
  it("add sends exactly one request; the paired transaction is created server-side with the deterministic id", async () => {
    store().addLendBorrow(lb(), "cat-food");
    const id = store().lendBorrowTransactions[0].id;
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].url).toBe("/api/lend-borrow");
    expect(sent[0].body).toMatchObject({ id, category: "cat-food" });
    const txCreate = mocks.calls.find((c) => c.model === "transaction" && c.op === "create");
    expect((txCreate?.arg as { data: Record<string, unknown> }).data).toMatchObject({
      id: pairedTransactionId(id),
      userId: "user-me",
      title: "Lent to Rahim",
      type: "expense",
      category: "cat-food",
      notes: "bKash (Lend & Borrow)",
    });
  });

  it("add without a category sends the user's Others category (or cat-others)", async () => {
    store().addLendBorrow(lb());
    const sent = await settle();
    expect((sent[0].body as { category: string }).category).toBe("cat-others");
    await clearSent();
    useStore.setState({ categories: [{ id: "c-oth", name: "others", color: "#000000", icon: "x" }] });
    store().addLendBorrow(lb());
    expect((((await settle())[0].body) as { category: string }).category).toBe("c-oth");
  });

  it("edit (with a category) and delete pass", async () => {
    store().addLendBorrow(lb());
    const id = store().lendBorrowTransactions[0].id;
    await clearSent();
    store().updateLendBorrow(id, lb({ amount: 750, type: "borrowed" }), "cat-food");
    store().deleteLendBorrow(id);
    expectAllAccepted(await settle(), 2);
  });
});

// ─── Budgets ───────────────────────────────────────────────

describe("client payloads: budgets", () => {
  it("set for a default category and for 'overall' passes", async () => {
    store().setBudget("cat-food", 5000, getCurrentMonth());
    store().setBudget("overall", 40000.5, getCurrentMonth());
    expectAllAccepted(await settle(), 2);
  });

  it("set for a uuid category passes", async () => {
    store().setBudget(crypto.randomUUID(), 100, "2026-01");
    expectAllAccepted(await settle(), 1);
  });

  it("copy-from-last-month (budget/page.tsx:87) passes for every month boundary", async () => {
    for (const month of ["2026-01", "2026-02", "2026-12"]) {
      store().setBudget("cat-food", 1234.56, month);
    }
    const sent = await settle();
    expectAllAccepted(sent, 3);
    expect(sent[0].body).toEqual({ id: expect.stringMatching(UUID_RE), category: "cat-food", amount: 1234.56, month: "2026-01" });
  });

  it("delete and clear pass", async () => {
    store().setBudget("cat-food", 1, "2026-03");
    const id = store().budgets[0].id;
    await clearSent();
    store().deleteBudget(id);
    store().clearBudgets();
    expectAllAccepted(await settle(), 2);
  });
});

// ─── Settings, merchant map, snapshot, AI ──────────────────

describe("client payloads: settings", () => {
  it.each(["light", "dark", "system"] as const)("setTheme(%s) passes", async (t) => {
    store().setTheme(t);
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].body).toEqual({ theme: t });
  });

  it.each(["৳", "$", "€"] as const)("setCurrency(%s) passes", async (c) => {
    store().setCurrency(c);
    expectAllAccepted(await settle(), 1);
  });

  it("resetSettings sends DEFAULT_SETTINGS and passes", async () => {
    store().resetSettings();
    expectAllAccepted(await settle(), 1);
  });

  it("the upsert only receives theme and currency plus the session userId", async () => {
    store().setTheme("dark");
    await settle();
    const up = mocks.calls.find((c) => c.model === "settings" && c.op === "upsert")!;
    expect(up.arg).toMatchObject({
      where: { userId: "user-me" },
      update: { theme: "dark" },
      create: { userId: "user-me", theme: "dark" },
    });
  });
});

describe("client payloads: merchant map", () => {
  it("set (store passes the raw, un-lowercased merchant) and delete pass", async () => {
    store().setMerchantCategory("  Pathao Food ", "cat-food");
    store().deleteMerchantMapping("Pathao Food");
    const sent = await settle();
    expectAllAccepted(sent, 2);
    const up = mocks.calls.find((c) => c.model === "merchantMapping" && c.op === "upsert")!;
    expect((up.arg as { where: { userId_merchant: { merchant: string } } }).where.userId_merchant.merchant).toBe("pathao food");
  });

  it("a 100-character merchant (the schema cap) passes", async () => {
    store().setMerchantCategory("m".repeat(100), "cat-food");
    expectAllAccepted(await settle(), 1);
  });

  it("TransactionForm saves merchant = title.trim(); a legitimate 150-char title must not 400 the merchant mapping", async () => {
    // TransactionForm.tsx:180 calls setMerchantCategory(title.trim(), category) and the
    // transaction title limit is 200, so a 101..200 char title is a valid transaction.
    const title = "Long merchant name ".repeat(8).trim().slice(0, 150);
    store().addTransaction({ ...txForm, title });
    store().setMerchantCategory(title, "cat-food");
    expectAllAccepted(await settle(), 2);
  });
});

describe("client payloads: net-worth snapshot", () => {
  it("takeSnapshot with assets, liabilities and a negative net worth passes", async () => {
    store().addAsset({ name: "A", amount: 100, type: "cash", icon: "💵" });
    store().addLiability({ name: "L", amount: 900.25, type: "loan", icon: "📋" });
    await clearSent();
    store().takeSnapshot("2026-03");
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].body).toEqual({ month: "2026-03", assets: 100, liabilities: 900.25, netWorth: -800.25 });
  });

  it("api.netWorthSnapshots.ensure sends the client month as a query param and is accepted", async () => {
    await clearSent();
    await api.netWorthSnapshots.ensure(getCurrentMonth());
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].url).toBe(`/api/net-worth-snapshots/ensure?month=${getCurrentMonth()}`);
    expect(sent[0].body).toBeUndefined();
  });

  it("empty snapshot (0/0/0) passes", async () => {
    store().takeSnapshot(getCurrentMonth());
    expectAllAccepted(await settle(), 1);
  });
});

describe("client payloads: AI", () => {
  it("setAiSummary (AiSpendingSummary.tsx:86) passes", async () => {
    store().setAiSummary({ text: "You spent less this week.", generatedAt: new Date().toISOString(), transactionCount: 42 });
    expectAllAccepted(await settle(), 1);
  });

  it("an AI summary at max_tokens-scale length passes", async () => {
    store().setAiSummary({ text: "word ".repeat(250).trim(), generatedAt: new Date().toISOString(), transactionCount: 0 });
    expectAllAccepted(await settle(), 1);
  });

  it("spending-summary request (AiSpendingSummary.tsx:67) passes validation", async () => {
    // Groq is never reached: validation failure would be 400 before any outbound fetch.
    const origKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = "dummy";
    const outbound = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", (u: string, i?: RequestInit) => (String(u).startsWith("http") ? outbound() : fakeFetch(u, i)));
    const res = await fetch("/api/spending-summary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        weeklySpending: [{ category: "Food", amount: 560.5, count: 2 }],
        priorWeekSpending: [],
        totalIncome: 0,
        totalExpense: 560.5,
        currency: "৳",
        period: "the last 7 days",
      }),
    });
    process.env.GROQ_API_KEY = origKey;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    expect(res.status, JSON.stringify(captured.at(-1)?.resBody)).not.toBe(400);
  });

  it("categorize-merchant request (auto-categorize.ts:79) passes validation", async () => {
    const origKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = "dummy";
    vi.stubGlobal("fetch", (u: string, i?: RequestInit) =>
      String(u).startsWith("http")
        ? Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: "cat-food" } }] }), { status: 200 }))
        : fakeFetch(u, i)
    );
    const res = await fetch("/api/categorize-merchant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        merchant: "Unknown Cafe",
        categories: DEFAULT_CATEGORIES.map((c: Category) => ({ id: c.id, name: c.name })),
      }),
    });
    process.env.GROQ_API_KEY = origKey;
    if (origKey === undefined) delete process.env.GROQ_API_KEY;
    expect(res.status, JSON.stringify(captured.at(-1)?.resBody)).not.toBe(400);
  });
});

// ─── Import ────────────────────────────────────────────────

describe("client payloads: imports", () => {
  it("CSV import of sample-transactions.csv (import/page.tsx:90-95) is fully accepted", async () => {
    const text = readFileSync(join(process.cwd(), "sample-transactions.csv"), "utf8");
    const rows = await parseCsv(new File([text], "sample-transactions.csv", { type: "text/csv" }), DEFAULT_CATEGORIES, []);
    expect(rows.length).toBeGreaterThan(20);
    // verbatim from handleImport
    const txData = csvRowsToTransactions(rows);
    const txWithIds = txData.map((t) => ({ ...t, id: crypto.randomUUID() }));
    store().importTransactions(txWithIds);
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].url).toBe("/api/transactions/import");
    expect((sent[0].resBody as { count: number }).count).toBe(txWithIds.length);
    const created = mocks.calls.find((c) => c.model === "transaction" && c.op === "createMany")!;
    for (const row of (created.arg as { data: { userId: string }[] }).data) expect(row.userId).toBe("user-me");
  });

  it("CSV import with long descriptions (>200 chars) is clamped client-side and accepted", async () => {
    const long = "Very long bank narration ".repeat(20);
    const csv = `Date,Description,Amount\n2026-03-01,"${long}",-10\n2026-03-02,Coffee,-4.5\n`;
    const rows = await parseCsv(new File([csv], "x.csv"), DEFAULT_CATEGORIES, []);
    store().importTransactions(csvRowsToTransactions(rows).map((t) => ({ ...t, id: crypto.randomUUID() })));
    expectAllAccepted(await settle(), 1);
  });

  it("CSV import of the maximum row count (5000) is accepted", async () => {
    const many: Transaction[] = Array.from({ length: 5000 }, (_, i) => ({
      ...txForm,
      id: crypto.randomUUID(),
      title: `Row ${i}`,
    }));
    store().importTransactions(many);
    const sent = await settle();
    expectAllAccepted(sent, 1);
  });

  it("JSON import of the settings export format with raw DB rows (userId/createdAt/updatedAt) is accepted", async () => {
    // settings/page.tsx:30 exports { transactions, categories, budgets, settings }; the
    // transactions come from /api/data so they carry DB-only columns.
    const exported = JSON.parse(
      JSON.stringify({
        transactions: [
          { id: crypto.randomUUID(), userId: "user-me", title: "Salary", amount: 55000, type: "income", category: "cat-salary", date: "2026-03-01", notes: "", createdAt: new Date(), updatedAt: new Date() },
          { id: crypto.randomUUID(), userId: "user-me", title: "Lunch", amount: 280, type: "expense", category: "cat-food", date: "2026-03-03", notes: "n", createdAt: new Date(), updatedAt: new Date() },
        ],
        categories: DEFAULT_CATEGORIES,
        budgets: [],
        settings: DEFAULT_SETTINGS,
      })
    );
    store().importTransactions(exported.transactions);
    const sent = await settle();
    expectAllAccepted(sent, 1);
    for (const row of sent[0].body as Record<string, unknown>[]) {
      expect(row).not.toHaveProperty("userId");
      expect(row).not.toHaveProperty("createdAt");
      expect(row).not.toHaveProperty("updatedAt");
    }
  });

  it("JSON import of a legacy export without ids/notes is handled (documented outcome)", async () => {
    // Older exports may lack id. api.ts sends id: undefined, which JSON drops; the server then
    // generates one.
    const legacy = [{ title: "Old", amount: 5, type: "expense", category: "cat-food", date: "2024-01-01" }] as unknown as Transaction[];
    store().importTransactions(legacy);
    expectAllAccepted(await settle(), 1);
  });

  it("api.transactions.import sends exactly the 7 writable keys", async () => {
    await api.transactions.import([{ ...txForm, id: crypto.randomUUID(), userId: "x", createdAt: "y" } as Transaction]);
    expect(Object.keys((captured[0].body as object[])[0]).sort()).toEqual(
      ["amount", "category", "date", "id", "notes", "title", "type"]
    );
  });
});

// ─── Demo data (T31) ───────────────────────────────────────

describe("client payloads: demo data", () => {
  it("Load demo data: the bulk import, goal and budgets the store sends are all accepted by the real routes", async () => {
    const res = store().loadDemoData();
    expect(res).not.toBeNull();
    const sent = await settle();
    expectAllAccepted(sent);
    const urls = sent.map((c) => `${c.method} ${c.url}`);
    expect(urls.filter((u) => u === "POST /api/transactions/import")).toHaveLength(1);
    expect(urls.filter((u) => u === "POST /api/savings-goals")).toHaveLength(1);
    expect(urls.filter((u) => u === "POST /api/budgets")).toHaveLength(2);
    expect(urls.some((u) => u.startsWith("DELETE"))).toBe(false);
  });

  it("Remove demo data: one POST accepted by the real route, every delete scoped to the user", async () => {
    store().loadDemoData();
    await settle();
    captured = [];
    mocks.calls.length = 0;
    const ids = store().budgets.map((b) => b.id);
    store().removeDemoData(ids);
    const sent = await settle();
    expectAllAccepted(sent, 1);
    expect(sent[0].url).toBe("/api/demo-data/remove");
    const sentBody = sent[0].body as { budgetIds: string[]; goalIds: string[] };
    expect(sentBody.budgetIds.sort()).toEqual([...ids].sort());
    expect(sentBody.goalIds).toHaveLength(1);
    const deletes = mocks.calls.filter((c) => c.op === "deleteMany");
    expect(deletes.map((c) => c.model).sort()).toEqual(["budget", "savingsGoal", "transaction"]);
    for (const d of deletes) expect((d.arg as { where: { userId: string } }).where.userId).toBe("user-me");
    expect(store().transactions).toEqual([]);
  });
});

// ─── Static: every api.ts mutation is mapped ───────────────

describe("coverage guard", () => {
  it("every non-GET route used by src/lib/api.ts has a dispatcher entry", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/api.ts"), "utf8");
    const urls = [...src.matchAll(/request(?:<[^>]*>)?\(\s*[`"]([^`"]+)[`"]/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "x"));
    expect(urls.length).toBeGreaterThan(30);
    const unmapped = urls
      .map((u) => `/api${u}`)
      .filter((u) => !["/api/data", "/api/reset", "/api/categories/reset"].includes(u))
      .filter((u) => !ROUTES.some(([re]) => re.test(u)));
    expect(unmapped).toEqual([]);
  });
});

void NextResponse;
