/**
 * T25 end-to-end checks for two client/server contract quirks.
 *
 * Drives the REAL store and the REAL client (src/lib/api.ts); `fetch` is routed to the REAL
 * route handlers, with auth mocked and Prisma replaced by a tiny in-memory fake that behaves
 * like the generated client for the fields under test:
 * - liabilities: the enum is stored and returned as `other_liability` (`@map("other")`);
 * - savings goals: `category` is a nullable column, and an `undefined` field is ignored by
 *   Prisma's update (JSON.stringify drops it before it ever reaches the server).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => {
  const db = { liability: [] as Record<string, unknown>[], savingsGoal: [] as Record<string, unknown>[] };
  const calls: { model: string; op: string; arg: unknown }[] = [];

  const crud = (model: "liability" | "savingsGoal") => ({
    findMany: async () => db[model].map((r) => ({ ...r })),
    create: async (arg: { data: Record<string, unknown> }) => {
      calls.push({ model, op: "create", arg });
      const row = { createdAt: new Date(0), updatedAt: new Date(0), ...arg.data };
      db[model].push(row);
      return { ...row };
    },
    update: async (arg: { where: { id: string; userId: string }; data: Record<string, unknown> }) => {
      calls.push({ model, op: "update", arg });
      const row = db[model].find((r) => r.id === arg.where.id && r.userId === arg.where.userId);
      if (!row) throw Object.assign(new Error("not found"), { code: "P2025" });
      for (const [k, v] of Object.entries(arg.data)) if (v !== undefined) row[k] = v; // Prisma ignores undefined
      return { ...row };
    },
    delete: async () => ({}),
  });

  const liability = crud("liability");
  const savingsGoal = crud("savingsGoal");
  const prisma = new Proxy({ liability, savingsGoal } as Record<string, unknown>, {
    get(target, model: string) {
      if (model in target) return target[model];
      // Every other model is empty: only liabilities and goals matter here.
      return new Proxy(
        {},
        {
          get: (_m, op: string) => async () => {
            if (op === "findMany") return model === "category" ? [{ id: "cat-1", name: "Food", userId: "user-me" }] : [];
            return null;
          },
        }
      );
    },
  });
  return { requireAuth: vi.fn(), prisma, db, calls };
});

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import * as dataRoute from "@/app/api/data/route";
import * as liabRoute from "@/app/api/liabilities/route";
import * as liabIdRoute from "@/app/api/liabilities/[id]/route";
import * as goalRoute from "@/app/api/savings-goals/route";
import * as goalIdRoute from "@/app/api/savings-goals/[id]/route";

import { useStore } from "@/store";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";
import type { Liability, SavingsGoal } from "@/types";

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response> | Response;
type Mod = Partial<Record<"GET" | "POST" | "PATCH" | "DELETE", Handler>>;

const ROUTES: [RegExp, Mod, boolean][] = [
  [/^\/api\/data$/, dataRoute as Mod, false],
  [/^\/api\/liabilities\/([^/]+)$/, liabIdRoute as Mod, true],
  [/^\/api\/liabilities$/, liabRoute as Mod, false],
  [/^\/api\/savings-goals\/([^/]+)$/, goalIdRoute as Mod, true],
  [/^\/api\/savings-goals$/, goalRoute as Mod, false],
];

interface Captured {
  method: string;
  url: string;
  rawBody: string | undefined;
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
  captured.push({
    method,
    url,
    rawBody: init.body as string | undefined,
    status: res.status,
    resBody: await res.clone().json().catch(() => null),
  });
  return res;
}

async function settle() {
  await flushMutations();
  while (pending.length) {
    const batch = pending;
    pending = [];
    await Promise.all(batch);
  }
}

const UUID_L = "3b241101-e2bb-4255-8caf-4136c566a962";
const UUID_G = "9d2a6b52-5a0e-4a3b-9c4b-0f6a9d2e7c11";
const store = () => useStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
  mocks.db.liability.length = 0;
  mocks.db.savingsGoal.length = 0;
  mocks.calls.length = 0;
  captured = [];
  pending = [];
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const p = dispatch(String(input), init);
    pending.push(p.catch(() => undefined));
    return p;
  });
  resetMutationState();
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
});

describe("liability type round trip (Prisma other_liability <-> client other)", () => {
  const liability = (over: Partial<Liability> = {}): Omit<Liability, "id"> => ({
    name: "Family loan",
    amount: 5000,
    type: "other",
    icon: "📦",
    ...over,
  });

  it("stores other_liability but every response says 'other'", async () => {
    store().addLiability(liability());
    await settle();

    expect(captured.every((c) => c.status < 300)).toBe(true);
    // Written as the Prisma enum key...
    expect(mocks.db.liability[0].type).toBe("other_liability");
    // ...but the create response speaks the client contract.
    const created = captured.find((c) => c.method === "POST")!;
    expect((created.resBody as Liability).type).toBe("other");

    const list = await (await dispatch("/api/liabilities")).json();
    expect(list[0].type).toBe("other");
  });

  it("GET /api/data returns 'other', and hydrateFromDb puts 'other' in the store", async () => {
    mocks.db.liability.push({
      id: UUID_L, userId: "user-me", name: "Card", amount: 10, type: "other_liability", icon: "💳",
    });
    const res = await dispatch("/api/data");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { liabilities: Liability[] }).liabilities[0].type).toBe("other");

    await store().hydrateFromDb();
    expect(store().liabilities).toHaveLength(1);
    expect(store().liabilities[0].type).toBe("other");
  });

  it("hydrateFromDb also normalises a server that still sends other_liability", async () => {
    mocks.db.liability.push({
      id: UUID_L, userId: "user-me", name: "Card", amount: 10, type: "other_liability", icon: "💳",
    });
    // Same payload, but pretend the route is the old one: bypass the route's mapping.
    vi.stubGlobal("fetch", async () =>
      new Response(
        JSON.stringify({
          transactions: [], categories: [], budgets: [], recurringTransactions: [], savingsGoals: [],
          assets: [], liabilities: mocks.db.liability, netWorthSnapshots: [], merchantMap: {},
          settings: null, aiSummary: null, lendBorrowTransactions: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    await store().hydrateFromDb();
    expect(store().liabilities[0].type).toBe("other");
  });

  it("edits to and from 'other' persist and the response stays 'other'", async () => {
    store().addLiability(liability({ type: "loan" }));
    await settle();
    const id = store().liabilities[0].id;
    expect(mocks.db.liability[0].type).toBe("loan");

    store().updateLiability(id, { type: "other" });
    await settle();
    expect(mocks.db.liability[0].type).toBe("other_liability");
    const patch = captured.filter((c) => c.method === "PATCH").at(-1)!;
    expect(patch.status).toBe(200);
    expect((patch.resBody as Liability).type).toBe("other");
    expect(store().liabilities[0].type).toBe("other");

    // Editing another field of an 'other' row leaves the type alone.
    store().updateLiability(id, { amount: 6000 });
    await settle();
    expect(mocks.db.liability[0]).toMatchObject({ type: "other_liability", amount: 6000 });

    store().updateLiability(id, { type: "mortgage" });
    await settle();
    expect(mocks.db.liability[0].type).toBe("mortgage");

    // Reload: what the store shows after a refresh equals what the user last chose.
    await store().hydrateFromDb();
    expect(store().liabilities[0]).toMatchObject({ type: "mortgage", amount: 6000 });
  });

  it("the server still accepts the Prisma spelling on write", async () => {
    const res = await dispatch("/api/liabilities", {
      method: "POST",
      body: JSON.stringify({ id: UUID_L, name: "x", amount: 1, type: "other_liability", icon: "📦" }),
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as Liability).type).toBe("other");
  });
});

describe("goals: unlinking the category persists", () => {
  const seedGoal = (over: Row = {}) =>
    mocks.db.savingsGoal.push({
      id: UUID_G, userId: "user-me", name: "Trip", targetAmount: 1000, savedAmount: 100,
      color: "#3b82f6", icon: "✈️", deadline: "", category: "cat-1", ...over,
    });

  const clientGoal = (): SavingsGoal => ({
    id: UUID_G, name: "Trip", targetAmount: 1000, savedAmount: 100, color: "#3b82f6", icon: "✈️",
    deadline: "", category: "cat-1",
  });

  it("sends category: null (not undefined) and the database row is unlinked", async () => {
    seedGoal();
    useStore.setState({ savingsGoals: [clientGoal()] });

    // Exactly what the goals page sends when "None (unlinked)" is chosen.
    store().updateSavingsGoal(UUID_G, { name: "Trip", category: null });
    await settle();

    const patch = captured.find((c) => c.method === "PATCH")!;
    expect(patch.status).toBe(200);
    expect(JSON.parse(patch.rawBody!)).toHaveProperty("category", null);
    expect(mocks.db.savingsGoal[0].category).toBeNull();
    expect(store().savingsGoals[0].category).toBeNull();

    // Survives a reload and the store accepts the null the server returns.
    await store().hydrateFromDb();
    expect(store().savingsGoals[0].category).toBeNull();
  });

  it("regression: undefined never reaches the server, so the link used to survive", async () => {
    seedGoal();
    useStore.setState({ savingsGoals: [clientGoal()] });
    store().updateSavingsGoal(UUID_G, { name: "Trip", category: undefined });
    await settle();
    const patch = captured.find((c) => c.method === "PATCH")!;
    expect(JSON.parse(patch.rawBody!)).not.toHaveProperty("category");
    expect(mocks.db.savingsGoal[0].category).toBe("cat-1");
  });

  it("can link, unlink and re-link; a new goal without a link is created with null", async () => {
    seedGoal({ category: null });
    useStore.setState({ savingsGoals: [{ ...clientGoal(), category: null }] });

    store().updateSavingsGoal(UUID_G, { category: "cat-1" });
    await settle();
    expect(mocks.db.savingsGoal[0].category).toBe("cat-1");

    store().updateSavingsGoal(UUID_G, { category: null });
    await settle();
    expect(mocks.db.savingsGoal[0].category).toBeNull();

    store().addSavingsGoal({
      name: "New", targetAmount: 50, savedAmount: 0, color: "#3b82f6", icon: "x", deadline: "", category: null,
    });
    await settle();
    expect(captured.filter((c) => c.status >= 300)).toEqual([]);
    expect(mocks.db.savingsGoal.at(-1)?.category).toBeNull();
  });
});
