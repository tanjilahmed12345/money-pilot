/**
 * T10 adversarial suite: all 7 [id] PATCH routes + settings, plus the create routes.
 * Style follows mass-assignment.test.ts (mocked prisma + session, real route handlers).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };
const UUID = "3b241101-e2bb-4255-8caf-4136c566a962";

const mocks = vi.hoisted(() => {
  const calls: { model: string; op: string; arg: unknown }[] = [];
  const state: { fail: unknown } = { fail: null };
  const prisma: object = new Proxy(
    {},
    {
      get(_t, model: string) {
        // Interactive transactions (lend-borrow create/update/delete, T22) run on the same proxy.
        if (model === "$transaction") return async (fn: (tx: unknown) => unknown) => fn(prisma);
        return new Proxy(
          {},
          {
            get(_m, op: string) {
              return async (arg: unknown) => {
                calls.push({ model, op, arg });
                if (state.fail) throw state.fail;
                if (op === "findMany") return [];
                return {};
              };
            },
          }
        );
      },
    }
  );
  return { requireAuth: vi.fn(), prisma, calls, state };
});

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH as patchTransaction } from "./transactions/[id]/route";
import { PATCH as patchCategory } from "./categories/[id]/route";
import { PATCH as patchRecurring } from "./recurring/[id]/route";
import { PATCH as patchGoal } from "./savings-goals/[id]/route";
import { PATCH as patchAsset } from "./assets/[id]/route";
import { PATCH as patchLiability } from "./liabilities/[id]/route";
import { PATCH as patchLendBorrow } from "./lend-borrow/[id]/route";
import { PATCH as patchSettings } from "./settings/route";
import { POST as postTransaction } from "./transactions/route";
import { POST as postImport } from "./transactions/import/route";
import { POST as postCategory } from "./categories/route";
import { POST as postBudget } from "./budgets/route";
import { POST as postRecurring } from "./recurring/route";
import { POST as postGoal } from "./savings-goals/route";
import { POST as postAsset } from "./assets/route";
import { POST as postLiability } from "./liabilities/route";
import { POST as postLendBorrow } from "./lend-borrow/route";
import { POST as postSnapshot } from "./net-worth-snapshots/route";
import { POST as postMerchant, DELETE as deleteMerchant } from "./merchant-map/route";
import { POST as postAiSummary } from "./ai-summary/route";

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

function req(method: string, body: string | undefined, headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost/api/x", {
    method,
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}
const params = (id = "row-1") => ({ params: Promise.resolve({ id }) });
const json = (o: unknown) => JSON.stringify(o);
const writes = () => mocks.calls.filter((c) => !["findMany", "findUnique", "findFirst"].includes(c.op));
/** Writes on one model. Lend-borrow also writes its paired transaction (covered in lend-borrow tests). */
const writesOn = (model: string) => writes().filter((c) => c.model === model);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.state.fail = null;
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
});

interface PatchCase {
  name: string;
  handler: Handler;
  model: string;
  valid: Record<string, unknown>;
  /** field that holds a money amount, if any */
  amountKey?: string;
  /** field validated as a short text, to test over-length */
  textKey: string;
}

const PATCH_CASES: PatchCase[] = [
  { name: "transactions", handler: patchTransaction as Handler, model: "transaction", valid: { title: "x" }, amountKey: "amount", textKey: "title" },
  { name: "categories", handler: patchCategory as Handler, model: "category", valid: { name: "x" }, textKey: "name" },
  { name: "recurring", handler: patchRecurring as Handler, model: "recurringTransaction", valid: { title: "x" }, amountKey: "amount", textKey: "title" },
  { name: "savings-goals", handler: patchGoal as Handler, model: "savingsGoal", valid: { name: "x" }, amountKey: "targetAmount", textKey: "name" },
  { name: "assets", handler: patchAsset as Handler, model: "asset", valid: { name: "x" }, amountKey: "amount", textKey: "name" },
  { name: "liabilities", handler: patchLiability as Handler, model: "liability", valid: { name: "x" }, amountKey: "amount", textKey: "name" },
  { name: "lend-borrow", handler: patchLendBorrow as Handler, model: "lendBorrowTransaction", valid: { person: "x" }, amountKey: "amount", textKey: "person" },
];

describe("all 7 [id] PATCH routes", () => {
  it("covers exactly 7 routes", () => {
    expect(PATCH_CASES).toHaveLength(7);
  });

  describe.each(PATCH_CASES)("PATCH $name/:id", (c) => {
    it("valid partial update is scoped to the session user and writes exactly the validated body", async () => {
      const res = await c.handler(req("PATCH", json(c.valid)), params("abc"));
      expect(res.status).toBe(200);
      const w = writesOn(c.model);
      expect(w).toHaveLength(1);
      expect(w[0].model).toBe(c.model);
      // Category's primary key is (userId, id) (T11), so it is addressed by the compound key.
      const where = c.model === "category" ? { userId_id: { userId: "user-me", id: "abc" } } : { id: "abc", userId: "user-me" };
      expect(w[0].arg).toEqual({ where, data: c.valid });
    });

    it.each([
      ["userId", "victim"],
      ["id", UUID],
      ["createdAt", "2020-01-01T00:00:00.000Z"],
      ["updatedAt", "2020-01-01T00:00:00.000Z"],
    ])("rejects %s with 400 and no DB write", async (key, value) => {
      const res = await c.handler(req("PATCH", json({ ...c.valid, [key]: value })), params());
      expect(res.status).toBe(400);
      expect(writes()).toHaveLength(0);
    });

    it("rejects a body that is ONLY userId (not just alongside valid keys)", async () => {
      const res = await c.handler(req("PATCH", json({ userId: "victim" })), params());
      expect(res.status).toBe(400);
      expect(writes()).toHaveLength(0);
    });

    it.each([["__proto__"], ["constructor"], ["prototype"]])("rejects own key %s (prototype pollution) and does not pollute", async (key) => {
      // JSON.parse creates an OWN property named __proto__ (does not set the prototype)
      const raw = `{"${key}":{"userId":"victim","polluted":true},${JSON.stringify(c.textKey).slice(0)}:"x"}`;
      const res = await c.handler(req("PATCH", raw), params());
      expect(res.status).toBe(400);
      expect(writes()).toHaveLength(0);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(({} as Record<string, unknown>).userId).toBeUndefined();
    });

    it("rejects __proto__ even when it is the only key", async () => {
      const res = await c.handler(req("PATCH", '{"__proto__":{"userId":"victim"}}'), params());
      expect(res.status).toBe(400);
      expect(writes()).toHaveLength(0);
    });

    it("rejects a deeply nested object as a value (no 500, no crash)", async () => {
      const depth = 3000;
      const nested = "[".repeat(depth) + "]".repeat(depth);
      const res = await c.handler(req("PATCH", `{"${c.textKey}":${nested}}`), params());
      expect(res.status).toBe(400);
      expect(writes()).toHaveLength(0);
    });

    it("rejects a deeply nested object under an unknown key", async () => {
      let nested = '"x"';
      for (let i = 0; i < 2000; i++) nested = `{"a":${nested}}`;
      const res = await c.handler(req("PATCH", `{"extra":${nested}}`), params());
      expect(res.status).toBe(400);
      expect(writes()).toHaveLength(0);
    });

    it("rejects a nested object / array / null / boolean in a text field", async () => {
      for (const v of [{ a: 1 }, [1], null, true, 5]) {
        const res = await c.handler(req("PATCH", json({ [c.textKey]: v })), params());
        expect(res.status, JSON.stringify(v)).toBe(400);
      }
      expect(writes()).toHaveLength(0);
    });

    it("rejects whitespace-only and over-long text", async () => {
      for (const v of ["   ", "", "x".repeat(201)]) {
        const res = await c.handler(req("PATCH", json({ [c.textKey]: v })), params());
        expect(res.status, `len ${v.length}`).toBe(400);
      }
      expect(writes()).toHaveLength(0);
    });

    it("trims text before writing", async () => {
      await c.handler(req("PATCH", json({ [c.textKey]: "  padded  " })), params());
      expect((writes()[0].arg as { data: Record<string, unknown> }).data[c.textKey]).toBe("padded");
    });

    it("rejects an empty object body (at least one field required)", async () => {
      const res = await c.handler(req("PATCH", "{}"), params());
      expect(res.status).toBe(400);
      expect(writes()).toHaveLength(0);
    });

    it.each([["empty string", ""], ["whitespace", "   "], ["invalid json", "{oops"], ["truncated", '{"a":'], ["NaN literal", '{"amount":NaN}'], ["Infinity literal", '{"amount":Infinity}']])(
      "returns 400 for %s body",
      async (_n, raw) => {
        const res = await c.handler(req("PATCH", raw), params());
        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(/Invalid JSON|Invalid request body|Could not read/);
        expect(writes()).toHaveLength(0);
      }
    );

    it.each([["null", "null"], ["array", "[]"], ["string", '"x"'], ["number", "5"], ["true", "true"]])(
      "returns 400 for a top-level %s",
      async (_n, raw) => {
        const res = await c.handler(req("PATCH", raw), params());
        expect(res.status).toBe(400);
        expect(writes()).toHaveLength(0);
      }
    );

    it("returns 400 (not 500) for a request with no body at all", async () => {
      const res = await c.handler(req("PATCH", undefined), params());
      expect(res.status).toBe(400);
    });

    it("returns 413 for a 2 MB body (no content-length header, chunk-length path)", async () => {
      const body = json({ [c.textKey]: "a".repeat(2 * 1024 * 1024) });
      const res = await c.handler(req("PATCH", body), params());
      expect(res.status).toBe(413);
      expect(writes()).toHaveLength(0);
    });

    it("returns 413 for a declared content-length of 2 MB before reading the body", async () => {
      const res = await c.handler(req("PATCH", "{}", { "content-length": String(2 * 1024 * 1024) }), params());
      expect(res.status).toBe(413);
    });

    it("accepts a body just under the 1 MB cap boundary check (rejected by schema, not size)", async () => {
      const body = json({ [c.textKey]: "a".repeat(900_000) });
      const res = await c.handler(req("PATCH", body), params());
      expect(res.status).toBe(400); // too long for the field, but not 413
    });

    it("maps P2025 to 404 and P2002 to 409; other errors are a generic 500 without leaking", async () => {
      mocks.state.fail = Object.assign(new Error("secret row data"), { code: "P2025" });
      expect((await c.handler(req("PATCH", json(c.valid)), params("nope"))).status).toBe(404);
      mocks.state.fail = Object.assign(new Error("secret row data"), { code: "P2002" });
      expect((await c.handler(req("PATCH", json(c.valid)), params())).status).toBe(409);
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.state.fail = new Error("connection string postgres://user:pw@host/db");
      const res = await c.handler(req("PATCH", json(c.valid)), params());
      expect(res.status).toBe(500);
      expect(JSON.stringify(await res.json())).not.toMatch(/postgres|pw@host|secret/);
      spy.mockRestore();
    });

    it("returns 401 and touches nothing when unauthenticated", async () => {
      mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
      const res = await c.handler(req("PATCH", json(c.valid)), params());
      expect(res.status).toBe(401);
      expect(mocks.calls).toHaveLength(0);
    });

    it("never takes the scope from the URL/id param or body: where.userId is always the session user", async () => {
      await c.handler(req("PATCH", json(c.valid)), params("other-users-row"));
      const arg = writes()[0].arg as { where: { userId?: string; userId_id?: { userId: string } } };
      expect(arg.where.userId ?? arg.where.userId_id?.userId).toBe("user-me");
    });

    it("error bodies never echo submitted values", async () => {
      const secret = "SUPER-SECRET-VALUE-123";
      const res = await c.handler(req("PATCH", json({ userId: secret })), params());
      expect(JSON.stringify(await res.json())).not.toContain(secret);
    });

    if (c.amountKey) {
      const key = c.amountKey;
      it.each([
        ["numeric string", `{"${key}":"100"}`],
        ["numeric string with exponent", `{"${key}":"1e3"}`],
        ["1e309 (Infinity after JSON.parse)", `{"${key}":1e309}`],
        ["-1e309", `{"${key}":-1e309}`],
        ["above the 1e12 cap", `{"${key}":1000000000001}`],
        ["negative", `{"${key}":-5}`],
        ["null", `{"${key}":null}`],
        ["array", `{"${key}":[100]}`],
        ["object", `{"${key}":{"$gt":0}}`],
        ["boolean", `{"${key}":true}`],
        ["bigint-like huge digits", `{"${key}":${"9".repeat(400)}}`],
      ])("rejects %s for %s amount", async (_n, raw) => {
        const res = await c.handler(req("PATCH", raw), params());
        expect(res.status).toBe(400);
        expect(writes()).toHaveLength(0);
      });

      it("accepts the boundary amount 1e12 and a small decimal", async () => {
        expect((await c.handler(req("PATCH", `{"${key}":1000000000000}`), params())).status).toBe(200);
        expect((await c.handler(req("PATCH", `{"${key}":0.01}`), params())).status).toBe(200);
      });
    }
  });

  it("transactions: amount 0 and a non-calendar date are rejected", async () => {
    expect((await patchTransaction(req("PATCH", '{"amount":0}'), params())).status).toBe(400);
    for (const d of ["2026-02-30", "2026-13-01", "26-01-01", "2026-1-1", "2026-03-04T00:00:00Z", "1899-12-31", "2101-01-01", "' OR 1=1"]) {
      expect((await patchTransaction(req("PATCH", json({ date: d })), params())).status, d).toBe(400);
    }
    expect((await patchTransaction(req("PATCH", '{"type":"bogus"}'), params())).status).toBe(400);
    expect((await patchTransaction(req("PATCH", '{"date":"2024-02-29"}'), params())).status).toBe(200);
  });

  it("recurring: enum, tag, date and boolean fields are validated", async () => {
    for (const bad of [{ frequency: "hourly" }, { tag: "weird" }, { paused: "true" }, { nextDueDate: "tomorrow" }, { startDate: 5 }]) {
      expect((await patchRecurring(req("PATCH", json(bad)), params())).status, JSON.stringify(bad)).toBe(400);
    }
    for (const good of [{ tag: null }, { nextDueDate: null }, { nextDueDate: "" }, { paused: true }, { frequency: "yearly" }]) {
      expect((await patchRecurring(req("PATCH", json(good)), params())).status, JSON.stringify(good)).toBe(200);
    }
  });

  it("recurring: '' dates are stored as null", async () => {
    await patchRecurring(req("PATCH", '{"nextDueDate":""}'), params());
    expect((writes()[0].arg as { data: unknown }).data).toEqual({ nextDueDate: null });
  });

  it("categories: colour must be hex or var(--token); icon capped", async () => {
    for (const bad of ["red", "javascript:alert(1)", "#12", "url(x)", "var(--a;b)", "#gggggg"]) {
      expect((await patchCategory(req("PATCH", json({ color: bad })), params())).status, bad).toBe(400);
    }
    for (const good of ["#fff", "#3b82f6", "#3b82f680", "var(--success)"]) {
      expect((await patchCategory(req("PATCH", json({ color: good })), params())).status, good).toBe(200);
    }
    expect((await patchCategory(req("PATCH", json({ icon: "x".repeat(33) })), params())).status).toBe(400);
  });

  it("liabilities: both 'other' and 'other_liability' accepted, unknown rejected, 'other' normalised", async () => {
    expect((await patchLiability(req("PATCH", '{"type":"other"}'), params())).status).toBe(200);
    expect((writes()[0].arg as { data: { type: string } }).data.type).toBe("other_liability");
    expect((await patchLiability(req("PATCH", '{"type":"other_liability"}'), params())).status).toBe(200);
    expect((await patchLiability(req("PATCH", '{"type":"hack"}'), params())).status).toBe(400);
  });

  it("goals: savedAmount may be 0 but not negative; targetAmount must be > 0", async () => {
    expect((await patchGoal(req("PATCH", '{"savedAmount":0}'), params())).status).toBe(200);
    expect((await patchGoal(req("PATCH", '{"savedAmount":-1}'), params())).status).toBe(400);
    expect((await patchGoal(req("PATCH", '{"targetAmount":0}'), params())).status).toBe(400);
    expect((await patchGoal(req("PATCH", '{"savedAmount":"5"}'), params())).status).toBe(400);
  });
});

// ─── Settings ──────────────────────────────────────────────

describe("PATCH /api/settings", () => {
  it.each([
    ["userId", "victim"],
    ["id", UUID],
    ["createdAt", "2020-01-01T00:00:00.000Z"],
    ["updatedAt", "2020-01-01T00:00:00.000Z"],
  ])("rejects %s", async (key, value) => {
    const res = await patchSettings(req("PATCH", json({ theme: "dark", [key]: value })));
    expect(res.status).toBe(400);
    expect(writes()).toHaveLength(0);
  });

  it.each([["__proto__"], ["constructor"]])("rejects own key %s", async (key) => {
    const res = await patchSettings(req("PATCH", `{"${key}":{"userId":"victim"},"theme":"dark"}`));
    expect(res.status).toBe(400);
    expect(writes()).toHaveLength(0);
    expect(({} as Record<string, unknown>).userId).toBeUndefined();
  });

  it("rejects invalid theme/currency values and types", async () => {
    for (const bad of [{ theme: "neon" }, { theme: 1 }, { theme: null }, { theme: { a: 1 } }, { currency: "¥" }, { currency: "BDT" }, { currency: 5 }, { theme: ["dark"] }]) {
      expect((await patchSettings(req("PATCH", json(bad)))).status, JSON.stringify(bad)).toBe(400);
    }
    expect(writes()).toHaveLength(0);
  });

  it("accepts every valid theme and currency, writing only those two fields", async () => {
    for (const theme of ["light", "dark", "system"]) {
      expect((await patchSettings(req("PATCH", json({ theme })))).status).toBe(200);
    }
    for (const currency of ["৳", "$", "€"]) {
      expect((await patchSettings(req("PATCH", json({ currency })))).status).toBe(200);
    }
    for (const w of writes()) {
      expect(w.model).toBe("settings");
      const a = w.arg as { where: { userId: string }; update: Record<string, unknown>; create: Record<string, unknown> };
      expect(a.where.userId).toBe("user-me");
      expect(a.create.userId).toBe("user-me");
      expect(Object.keys(a.update).sort()).toEqual(["currency", "theme"]);
      expect(Object.keys(a.create).sort()).toEqual(["currency", "theme", "userId"]);
    }
  });

  it("deeply nested, numeric-string, and 2 MB bodies are rejected", async () => {
    expect((await patchSettings(req("PATCH", `{"theme":${"[".repeat(3000)}${"]".repeat(3000)}}`))).status).toBe(400);
    expect((await patchSettings(req("PATCH", json({ theme: "dark", pad: "a".repeat(2 * 1024 * 1024) })))).status).toBe(413);
    expect((await patchSettings(req("PATCH", "{oops"))).status).toBe(400);
    expect((await patchSettings(req("PATCH", ""))).status).toBe(400);
    expect(writes()).toHaveLength(0);
  });

  it("empty object body: documents current behaviour (no 400 is required by the task text)", async () => {
    const res = await patchSettings(req("PATCH", "{}"));
    // Observation only: {} is accepted and upserts with both fields undefined (no-op / creates default row).
    expect([200, 400]).toContain(res.status);
  });

  it("requires auth", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    expect((await patchSettings(req("PATCH", '{"theme":"dark"}'))).status).toBe(401);
    expect(mocks.calls).toHaveLength(0);
  });
});

// ─── Create / upsert / import routes ───────────────────────

const CREATE_CASES: { name: string; handler: Handler; model: string; valid: Record<string, unknown> }[] = [
  { name: "transactions", handler: postTransaction as Handler, model: "transaction", valid: { title: "x", amount: 1, type: "expense", category: "cat-food", date: "2026-03-01", notes: "" } },
  { name: "categories", handler: postCategory as Handler, model: "category", valid: { name: "x", color: "#fff", icon: "🐶" } },
  { name: "recurring", handler: postRecurring as Handler, model: "recurringTransaction", valid: { title: "x", amount: 1, type: "expense", category: "c", frequency: "monthly" } },
  { name: "savings-goals", handler: postGoal as Handler, model: "savingsGoal", valid: { name: "x", targetAmount: 5, savedAmount: 0, color: "#fff", icon: "x", deadline: "" } },
  { name: "assets", handler: postAsset as Handler, model: "asset", valid: { name: "x", amount: 1, type: "bank", icon: "x" } },
  { name: "liabilities", handler: postLiability as Handler, model: "liability", valid: { name: "x", amount: 1, type: "loan", icon: "x" } },
  { name: "lend-borrow", handler: postLendBorrow as Handler, model: "lendBorrowTransaction", valid: { person: "x", amount: 1, type: "lent", method: "cash", date: "2026-03-01", note: "" } },
];

describe.each(CREATE_CASES)("POST $name", (c) => {
  it("valid body is created with the session userId (and optional client id)", async () => {
    const id = c.name === "categories" ? "cat-custom" : UUID;
    const res = await c.handler(req("POST", json({ id, ...c.valid })), params());
    expect(res.status).toBe(201);
    const data = (writes()[0].arg as { data: Record<string, unknown> }).data;
    expect(data.userId).toBe("user-me");
    expect(data.id).toBe(id);
  });

  it.each([["userId", "victim"], ["createdAt", "2020-01-01T00:00:00Z"], ["updatedAt", "x"], ["bogus", 1]])("rejects %s", async (k, v) => {
    const res = await c.handler(req("POST", json({ ...c.valid, [k]: v })), params());
    expect(res.status).toBe(400);
    expect(writes()).toHaveLength(0);
  });

  it("rejects __proto__ / constructor keys and a non-uuid id (injection via id)", async () => {
    expect((await c.handler(req("POST", `{"__proto__":{"userId":"v"},${json(c.valid).slice(1)}`), params())).status).toBe(400);
    expect((await c.handler(req("POST", `{"constructor":{"x":1},${json(c.valid).slice(1)}`), params())).status).toBe(400);
    for (const id of ["../../x", "'; DROP TABLE users;--", "x".repeat(100), 5, null, { a: 1 }]) {
      expect((await c.handler(req("POST", json({ ...c.valid, id })), params())).status, JSON.stringify(id)).toBe(400);
    }
    expect(writes()).toHaveLength(0);
  });

  it("returns 409 on duplicate id (P2002)", async () => {
    mocks.state.fail = Object.assign(new Error("x"), { code: "P2002" });
    expect((await c.handler(req("POST", json({ id: c.name === "categories" ? "cat-x" : UUID, ...c.valid })), params())).status).toBe(409);
  });

  it("returns 400 for empty / invalid JSON, 413 for 2 MB", async () => {
    expect((await c.handler(req("POST", ""), params())).status).toBe(400);
    expect((await c.handler(req("POST", "{oops"), params())).status).toBe(400);
    expect((await c.handler(req("POST", json({ ...c.valid, pad: "a".repeat(2 * 1024 * 1024) })), params())).status).toBe(413);
    expect(writes()).toHaveLength(0);
  });

  it("requires auth", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    expect((await c.handler(req("POST", json(c.valid)), params())).status).toBe(401);
    expect(mocks.calls).toHaveLength(0);
  });
});

describe("amount handling on create", () => {
  it.each([
    ["numeric string", '"100"'],
    ["1e309", "1e309"],
    ["zero", "0"],
    ["negative", "-1"],
    ["over cap", "1000000000001"],
    ["null", "null"],
  ])("transactions rejects %s amount", async (_n, v) => {
    const raw = `{"title":"x","amount":${v},"type":"expense","category":"c","date":"2026-03-01"}`;
    expect((await postTransaction(req("POST", raw))).status).toBe(400);
    expect(writes()).toHaveLength(0);
  });

  it("budgets rejects numeric strings, 1e309, bad month and extra keys", async () => {
    for (const raw of [
      '{"category":"c","amount":"5","month":"2026-03"}',
      '{"category":"c","amount":1e309,"month":"2026-03"}',
      '{"category":"c","amount":5,"month":"2026-13"}',
      '{"category":"c","amount":5,"month":"2026-3"}',
      '{"category":"c","amount":5,"month":"2026-03","userId":"v"}',
      '{"category":"c","amount":5,"month":"2026-03","id":"x"}',
    ]) {
      expect((await postBudget(req("POST", raw))).status, raw).toBe(400);
    }
    expect(writes()).toHaveLength(0);
    expect((await postBudget(req("POST", '{"category":"overall","amount":5,"month":"2026-03"}'))).status).toBe(201);
    const a = writes()[0].arg as { where: { userId_category_month: { userId: string } } };
    expect(a.where.userId_category_month.userId).toBe("user-me");
  });

  it("snapshots reject numeric strings, 1e309, extra keys; accept negative netWorth", async () => {
    for (const raw of [
      '{"month":"2026-03","assets":"1","liabilities":0,"netWorth":1}',
      '{"month":"2026-03","assets":1e309,"liabilities":0,"netWorth":1}',
      '{"month":"2026-03","assets":1,"liabilities":0,"netWorth":1,"userId":"v"}',
      '{"month":"2026-03","assets":-1,"liabilities":0,"netWorth":1}',
    ]) {
      expect((await postSnapshot(req("POST", raw))).status, raw).toBe(400);
    }
    expect((await postSnapshot(req("POST", '{"month":"2026-03","assets":1,"liabilities":5,"netWorth":-4}'))).status).toBe(201);
  });

  it("merchant-map rejects extra keys, __proto__, empty body; DELETE validates too", async () => {
    expect((await postMerchant(req("POST", '{"merchant":"a","categoryId":"c","userId":"v"}'))).status).toBe(400);
    expect((await postMerchant(req("POST", '{"__proto__":{"a":1},"merchant":"a","categoryId":"c"}'))).status).toBe(400);
    expect((await postMerchant(req("POST", ""))).status).toBe(400);
    expect((await deleteMerchant(req("DELETE", '{"merchant":"a","userId":"v"}'))).status).toBe(400);
    expect((await deleteMerchant(req("DELETE", ""))).status).toBe(400);
    expect(writes()).toHaveLength(0);
  });

  it("ai-summary rejects bad dates, non-integer counts, extras and over-long text", async () => {
    const ok = { text: "t", generatedAt: "2026-03-01T00:00:00.000Z", transactionCount: 1 };
    for (const bad of [
      { ...ok, generatedAt: "yesterday" },
      { ...ok, transactionCount: 1.5 },
      { ...ok, transactionCount: "1" },
      { ...ok, userId: "v" },
      { ...ok, text: "a".repeat(5001) },
      { ...ok, text: "   " },
    ]) {
      expect((await postAiSummary(req("POST", json(bad)))).status, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
    expect(writes()).toHaveLength(0);
  });
});

describe("POST /api/transactions/import", () => {
  const row = { title: "x", amount: 1, type: "expense", category: "c", date: "2026-03-01", notes: "" };

  it("accepts exactly 5000 rows and rejects 5001", async () => {
    mocks.calls.length = 0;
    expect((await postImport(req("POST", json(Array.from({ length: 5000 }, () => row))))).status).toBe(201);
    expect((await postImport(req("POST", json(Array.from({ length: 5001 }, () => row))))).status).toBe(400);
  });

  it("rejects a single bad row (all-or-nothing) and any row with userId/createdAt/__proto__", async () => {
    for (const bad of [{ ...row, userId: "v" }, { ...row, createdAt: "x" }, { ...row, amount: "1" }, { ...row, amount: 0 }, { ...row, date: "2026-02-30" }]) {
      mocks.calls.length = 0;
      expect((await postImport(req("POST", json([row, bad])))).status, JSON.stringify(bad)).toBe(400);
      expect(writes()).toHaveLength(0);
    }
    expect((await postImport(req("POST", `[{"__proto__":{"userId":"v"},"title":"x","amount":1,"type":"expense","category":"c","date":"2026-03-01"}]`))).status).toBe(400);
  });

  it("maps fields explicitly: an allowed row never carries extra keys into createMany", async () => {
    await postImport(req("POST", json([{ id: UUID, ...row }])));
    const data = (writes()[0].arg as { data: Record<string, unknown>[] }).data[0];
    expect(Object.keys(data).sort()).toEqual(["amount", "category", "date", "id", "notes", "title", "type", "userId"]);
    expect(data.userId).toBe("user-me");
  });

  it("returns 413 above 5 MB, 400 for empty, invalid, non-array, nested bodies", async () => {
    expect((await postImport(req("POST", json([{ ...row, notes: "a".repeat(6 * 1024 * 1024) }])))).status).toBe(413);
    expect((await postImport(req("POST", ""))).status).toBe(400);
    expect((await postImport(req("POST", "{oops"))).status).toBe(400);
    expect((await postImport(req("POST", "{}"))).status).toBe(400);
    expect((await postImport(req("POST", "[]"))).status).toBeLessThan(500);
    expect((await postImport(req("POST", "[".repeat(3000) + "]".repeat(3000)))).status).toBe(400);
  });

  it("an empty array: documents behaviour (must not be a 500)", async () => {
    const res = await postImport(req("POST", "[]"));
    expect([200, 201, 400]).toContain(res.status);
  });
});
