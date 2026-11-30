/**
 * T11: category ids are per user (primary key is (userId, id)).
 *
 * Prisma is replaced by a small in-memory fake with the semantics that matter here:
 *  - lazy operations (like PrismaPromise): `$transaction([...])` runs them in order,
 *    and any failure rolls the tables back;
 *  - a Category uniqueness rule that is either the NEW composite key (userId, id) or the
 *    OLD global key (id), to reproduce the bug this task fixes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { DEFAULT_CATEGORIES } from "@/lib/constants";

type Row = Record<string, unknown> & { userId: string };
// Rows of tables without a userId column (User) are cast to Row in the fake.

const fake = vi.hoisted(() => {
  class Lazy<T> implements PromiseLike<T> {
    constructor(private readonly fn: () => Promise<T>) {}
    run() {
      return this.fn();
    }
    then<A = T, B = never>(
      ok?: ((v: T) => A | PromiseLike<A>) | null,
      bad?: ((e: unknown) => B | PromiseLike<B>) | null
    ) {
      return this.fn().then(ok, bad);
    }
  }

  const p2002 = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
  const p2025 = () => Object.assign(new Error("Record not found"), { code: "P2025" });

  const state = {
    tables: {} as Record<string, Row[]>,
    /** "composite" = new schema, "global" = old schema where Category.id alone is the PK */
    categoryKey: "composite" as "composite" | "global",
    failOn: null as null | string, // e.g. "settings.create": throw when that op runs
    calls: [] as { model: string; op: string; arg: unknown }[],
    txKinds: [] as string[],
  };

  const table = (m: string) => (state.tables[m] ??= []);
  const matches = (r: Row, where: Record<string, unknown> = {}) =>
    Object.entries(where).every(([k, v]) => r[k] === v);
  const clone = <T,>(v: T): T => structuredClone(v);

  function categoryConflict(row: Row) {
    return table("category").some((r) =>
      state.categoryKey === "composite" ? r.userId === row.userId && r.id === row.id : r.id === row.id
    );
  }

  let seq = 0;
  function makeOp(model: string, op: string, arg: Record<string, unknown> = {}): Lazy<unknown> {
    return new Lazy(async () => {
      state.calls.push({ model, op, arg });
      if (state.failOn === `${model}.${op}`) throw new Error("injected failure");
      const rows = table(model);
      const where = (arg.where ?? {}) as Record<string, unknown>;
      switch (op) {
        case "findMany": {
          const found = rows.filter((r) => matches(r, where));
          if ((arg.orderBy as { createdAt?: string } | undefined)?.createdAt === "asc") {
            found.sort((a, b) => Number(a.createdAt as number | Date) - Number(b.createdAt as number | Date));
          }
          return clone(found);
        }
        case "findUnique": {
          const found = rows.find((r) => matches(r, where));
          return found ? clone(found) : null;
        }
        case "deleteMany": {
          const keep = rows.filter((r) => !matches(r, where));
          const count = rows.length - keep.length;
          state.tables[model] = keep;
          return { count };
        }
        case "createMany": {
          let count = 0;
          for (const d of arg.data as Row[]) {
            if (model === "category" && categoryConflict(d)) {
              if (arg.skipDuplicates) continue;
              throw p2002();
            }
            rows.push({ ...d, createdAt: d.createdAt ?? ++seq });
            count++;
          }
          return { count };
        }
        case "create": {
          const d = arg.data as Row;
          if (model === "category" && categoryConflict(d)) throw p2002();
          const row = { id: `gen-${++seq}`, ...d, createdAt: ++seq };
          rows.push(row);
          return clone(row);
        }
        case "update":
        case "delete": {
          let w = where;
          if (model === "category") {
            const k = (where as { userId_id?: { userId: string; id: string } }).userId_id;
            if (!k) throw new Error("category requires the compound key userId_id");
            w = { userId: k.userId, id: k.id };
          }
          const idx = rows.findIndex((r) => matches(r, w));
          if (idx < 0) throw p2025();
          if (op === "delete") return clone(rows.splice(idx, 1)[0]);
          rows[idx] = { ...rows[idx], ...(arg.data as object) };
          return clone(rows[idx]);
        }
        default:
          return {};
      }
    });
  }

  function snapshot() {
    return clone(state.tables);
  }

  const prisma = new Proxy(
    {},
    {
      get(_t, key: string) {
        if (key === "$transaction") {
          return async (arg: unknown) => {
            const before = snapshot();
            try {
              if (Array.isArray(arg)) {
                state.txKinds.push("array");
                const out: unknown[] = [];
                for (const op of arg) out.push(await (op as Lazy<unknown>).run());
                return out;
              }
              state.txKinds.push("interactive");
              return await (arg as (tx: unknown) => Promise<unknown>)(prisma);
            } catch (e) {
              state.tables = before; // rollback
              throw e;
            }
          };
        }
        return new Proxy(
          {},
          {
            get(_m, op: string) {
              return (a?: Record<string, unknown>) => {
                const lazy = makeOp(key, op, a);
                // Direct (non-transaction) calls behave like awaited Prisma calls.
                return lazy;
              };
            },
          }
        );
      },
    }
  );

  return {
    Lazy,
    state,
    prisma,
    requireAuth: vi.fn(),
    hash: vi.fn(async () => "hashed"),
    createToken: vi.fn(async () => "token"),
    /** stands in for user-queries.createUser (raw INSERT): writes into the fake User table */
    createUser: vi.fn(async (data: { name: string; email: string }) => {
      state.calls.push({ model: "user", op: "create", arg: data });
      if (state.failOn === "user.create") throw new Error("injected failure");
      const row = { id: `u-${++seq}`, name: data.name, email: data.email } as unknown as Row;
      (state.tables.user ??= []).push(row);
      return { id: row.id as string, name: data.name, email: data.email };
    }),
  };
});

vi.mock("@/lib/auth-api", () => ({ requireAuth: fake.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: fake.prisma }));
vi.mock("bcryptjs", () => ({ default: { hash: fake.hash } }));
vi.mock("@/lib/user-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/user-queries")>()),
  findUserByEmail: async () => null,
  createUser: fake.createUser,
}));
vi.mock("@/lib/rate-limit", () => ({
  rateLimit: async () => ({ ok: true }),
  rateLimitKey: (...p: string[]) => p.join(":"),
  getClientIp: () => "1.2.3.4",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/auth", () => ({
  createToken: fake.createToken,
  getTokenCookieOptions: (token: string) => ({ name: "token", value: token, httpOnly: true }),
}));

import { PATCH as patchCategory, DELETE as deleteCategory } from "./categories/[id]/route";
import { POST as resetCategories } from "./categories/reset/route";
import { POST as resetAll } from "./reset/route";
import { GET as getData } from "./data/route";
import { POST as register } from "./auth/register/route";
import { seedDefaultCategories } from "@/lib/seed-categories";

const A = { userId: "user-a", email: "a@example.com", name: "A" };
const B = { userId: "user-b", email: "b@example.com", name: "B" };
const asUser = (u: typeof A) => fake.requireAuth.mockResolvedValue([u, null]);

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (method: string, body: unknown) =>
  new NextRequest("http://localhost/api/x", {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

const cats = (userId: string) => (fake.state.tables.category ?? []).filter((r) => r.userId === userId);
const ids = (rows: Row[]) => rows.map((r) => r.id).sort();
const DEFAULT_IDS = DEFAULT_CATEGORIES.map((c) => c.id).sort();

function giveDefaults(userId: string) {
  fake.state.tables.category ??= [];
  for (const c of DEFAULT_CATEGORIES) fake.state.tables.category.push({ ...c, userId, createdAt: 1 });
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.state.tables = {};
  fake.state.categoryKey = "composite";
  fake.state.failOn = null;
  fake.state.calls = [];
  fake.state.txKinds = [];
  asUser(B);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("POST /api/categories/reset", () => {
  it("works for user B when user A already owns the default ids", async () => {
    giveDefaults(A.userId);
    giveDefaults(B.userId);
    fake.state.tables.category.push({ id: "custom-1", userId: B.userId, name: "Pets", color: "#000", icon: "x" });

    const res = await resetCategories();

    expect(res.status).toBe(200);
    const body = (await res.json()) as Row[];
    expect(ids(body)).toEqual(DEFAULT_IDS);
    expect(body.every((r) => r.userId === B.userId)).toBe(true);
    expect(ids(cats(B.userId))).toEqual(DEFAULT_IDS); // custom row gone, defaults back
    expect(ids(cats(A.userId))).toEqual(DEFAULT_IDS); // A untouched
  });

  it("runs delete + seed + read in ONE array transaction, scoped to the session user", async () => {
    giveDefaults(A.userId);
    await resetCategories();
    expect(fake.state.txKinds).toEqual(["array"]);
    const ops = fake.state.calls.map((c) => `${c.model}.${c.op}`);
    expect(ops).toEqual(["category.deleteMany", "category.createMany", "category.findMany"]);
    expect(fake.state.calls[0].arg).toEqual({ where: { userId: B.userId } });
    const seed = fake.state.calls[1].arg as { data: Row[]; skipDuplicates: boolean };
    expect(seed.data.every((d) => d.userId === B.userId)).toBe(true);
    expect(seed.skipDuplicates).toBe(false); // strict: a collision must abort, not silently skip
  });

  it("on the OLD global-id schema a collision rolls back: B keeps their categories instead of losing them", async () => {
    fake.state.categoryKey = "global";
    giveDefaults(A.userId);
    fake.state.tables.category.push({ id: "custom-1", userId: B.userId, name: "Pets", color: "#000", icon: "x" });

    const res = await resetCategories();

    expect(res.status).toBe(409); // P2002 via handlePrismaError
    expect(ids(cats(B.userId))).toEqual(["custom-1"]); // deleteMany was rolled back
    expect(ids(cats(A.userId))).toEqual(DEFAULT_IDS);
  });

  it("requires auth and does not touch the DB without it", async () => {
    fake.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    expect((await resetCategories()).status).toBe(401);
    expect(fake.state.calls).toHaveLength(0);
  });
});

describe("POST /api/reset", () => {
  function seedUserData(userId: string) {
    fake.state.tables.transaction ??= [];
    fake.state.tables.transaction.push({ id: `t-${userId}`, userId, title: "x" });
    fake.state.tables.settings ??= [];
    fake.state.tables.settings.push({ userId, theme: "dark", currency: "$" });
  }

  it("works for user B when user A already owns the default ids", async () => {
    giveDefaults(A.userId);
    seedUserData(A.userId);
    seedUserData(B.userId);

    const res = await resetAll();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(ids(cats(B.userId))).toEqual(DEFAULT_IDS);
    expect(ids(cats(A.userId))).toEqual(DEFAULT_IDS);
    // B's data wiped, A's untouched, B's settings re-created with the defaults
    expect(fake.state.tables.transaction.map((r) => r.userId)).toEqual([A.userId]);
    expect(fake.state.tables.settings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: A.userId, theme: "dark" }),
        expect.objectContaining({ userId: B.userId, theme: "system", currency: "৳" }),
      ])
    );
  });

  it("is a single array transaction (no Promise.all outside it): every op is scoped to the user", async () => {
    await resetAll();
    expect(fake.state.txKinds).toEqual(["array"]);
    expect(fake.state.calls.length).toBe(14); // 12 deleteMany + category createMany + settings create
    const deletes = fake.state.calls.filter((c) => c.op === "deleteMany");
    expect(deletes).toHaveLength(12);
    for (const d of deletes) expect(d.arg).toEqual({ where: { userId: B.userId } });
    // deletes come before re-seeding
    expect(fake.state.calls.slice(0, 12).every((c) => c.op === "deleteMany")).toBe(true);
  });

  it("rolls EVERYTHING back if the last step fails (nothing half-wiped)", async () => {
    giveDefaults(B.userId);
    seedUserData(B.userId);
    fake.state.failOn = "settings.create";

    const res = await resetAll();

    expect(res.status).toBe(500);
    expect(fake.state.tables.transaction.map((r) => r.userId)).toEqual([B.userId]);
    expect(ids(cats(B.userId))).toEqual(DEFAULT_IDS);
    expect(fake.state.tables.settings).toEqual([expect.objectContaining({ userId: B.userId, theme: "dark" })]);
  });

  it("on the OLD global-id schema a collision rolls back instead of leaving B with no categories", async () => {
    fake.state.categoryKey = "global";
    giveDefaults(A.userId);
    seedUserData(B.userId);
    fake.state.tables.category.push({ id: "custom-1", userId: B.userId, name: "Pets", color: "#000", icon: "x" });

    const res = await resetAll();

    expect(res.status).toBe(409);
    expect(ids(cats(B.userId))).toEqual(["custom-1"]);
    expect(fake.state.tables.transaction.map((r) => r.userId)).toEqual([B.userId]);
  });
});

describe("POST /api/auth/register", () => {
  const body = { name: "New", email: "new@example.com", password: "secret123" };

  it("seeds the default categories for the new user inside the same transaction as user creation", async () => {
    const res = await register(jsonReq("POST", body));

    expect(res.status).toBe(201);
    expect(fake.state.txKinds).toEqual(["interactive"]);
    const ops = fake.state.calls.map((c) => `${c.model}.${c.op}`);
    expect(ops.slice(-2)).toEqual(["user.create", "category.createMany"]);
    const newUser = fake.state.tables.user[0];
    expect(ids(cats(newUser.id as string))).toEqual(DEFAULT_IDS);
  });

  it("a seed failure rolls back the user (no account without categories) and returns 500", async () => {
    fake.state.failOn = "category.createMany";

    const res = await register(jsonReq("POST", body));

    expect(res.status).toBe(500);
    expect(fake.state.tables.user ?? []).toHaveLength(0);
    expect(fake.createToken).not.toHaveBeenCalled();
  });

  it("a second user registering while the first already owns cat-food succeeds and gets all defaults", async () => {
    giveDefaults("someone-else");
    const res = await register(jsonReq("POST", body));
    expect(res.status).toBe(201);
    const newUser = fake.state.tables.user[0];
    expect(ids(cats(newUser.id as string))).toEqual(DEFAULT_IDS);
  });
});

describe("GET /api/data lazy seed", () => {
  it("seeds the defaults (skipDuplicates) for a user with zero categories and returns them", async () => {
    giveDefaults(A.userId); // another user's rows must not count or collide

    const res = await getData();

    expect(res.status).toBe(200);
    const data = (await res.json()) as { categories: Row[] };
    expect(ids(data.categories)).toEqual(DEFAULT_IDS);
    expect(data.categories.every((c) => c.userId === B.userId)).toBe(true);
    const seed = fake.state.calls.find((c) => c.model === "category" && c.op === "createMany");
    expect((seed?.arg as { skipDuplicates: boolean }).skipDuplicates).toBe(true);
    expect(ids(cats(A.userId))).toEqual(DEFAULT_IDS);
  });

  it("does not write anything when the user already has categories", async () => {
    giveDefaults(B.userId);
    fake.state.tables.category.push({ id: "custom-1", userId: B.userId, name: "Pets", color: "#000", icon: "x", createdAt: 2 });

    const res = await getData();

    expect(res.status).toBe(200);
    expect(((await res.json()) as { categories: Row[] }).categories).toHaveLength(DEFAULT_CATEGORIES.length + 1);
    expect(fake.state.calls.some((c) => c.op === "createMany")).toBe(false);
  });

  it("concurrent first loads do not duplicate or fail", async () => {
    const [r1, r2] = await Promise.all([getData(), getData()]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(ids(cats(B.userId))).toEqual(DEFAULT_IDS);
  });

  it("returns the defaults in DEFAULT_CATEGORIES order (createdAt is staggered)", async () => {
    const res = await getData();
    const data = (await res.json()) as { categories: Row[] };
    expect(data.categories.map((c) => c.id)).toEqual(DEFAULT_CATEGORIES.map((c) => c.id));
  });

  it("a seed failure does not fail the data load: logs it and falls back to the defaults", async () => {
    fake.state.failOn = "category.createMany";

    const res = await getData();

    expect(res.status).toBe(200);
    const data = (await res.json()) as { categories: Row[]; transactions: unknown[] };
    expect(ids(data.categories)).toEqual(DEFAULT_IDS);
    expect(cats(B.userId)).toHaveLength(0); // fallback is response-only, nothing written
    expect(data.transactions).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(
      "[GET /api/data] default category seed failed",
      expect.objectContaining({ name: "Error" })
    );
  });

  it("by design, deleting every category brings the defaults back on the next load", async () => {
    giveDefaults(B.userId);
    for (const c of DEFAULT_CATEGORIES) {
      expect((await deleteCategory(jsonReq("DELETE", {}), params(c.id))).status).toBe(200);
    }
    expect(cats(B.userId)).toHaveLength(0);

    const data = (await (await getData()).json()) as { categories: Row[] };

    expect(ids(data.categories)).toEqual(DEFAULT_IDS);
  });

  it("works for a user whose ids collide on the OLD schema (no throw; response falls back to defaults)", async () => {
    fake.state.categoryKey = "global";
    giveDefaults(A.userId);
    const res = await getData();
    expect(res.status).toBe(200);
    expect(ids(((await res.json()) as { categories: Row[] }).categories)).toEqual(DEFAULT_IDS);
  });
});

describe("PATCH/DELETE /api/categories/:id use the compound key", () => {
  beforeEach(() => {
    giveDefaults(A.userId);
    giveDefaults(B.userId);
  });

  it("PATCH addresses (session user, id) and only changes that user's row", async () => {
    const res = await patchCategory(jsonReq("PATCH", { name: "Groceries" }), params("cat-food"));

    expect(res.status).toBe(200);
    expect(fake.state.calls[0]).toMatchObject({
      model: "category",
      op: "update",
      arg: { where: { userId_id: { userId: B.userId, id: "cat-food" } }, data: { name: "Groceries" } },
    });
    expect(cats(B.userId).find((r) => r.id === "cat-food")?.name).toBe("Groceries");
    expect(cats(A.userId).find((r) => r.id === "cat-food")?.name).toBe("Food");
  });

  it("PATCH returns 404 for an id only another user owns, and changes nothing", async () => {
    fake.state.tables.category.push({ id: "a-private", userId: A.userId, name: "Secret", color: "#000", icon: "x" });

    const res = await patchCategory(jsonReq("PATCH", { name: "Hacked" }), params("a-private"));

    expect(res.status).toBe(404);
    expect(cats(A.userId).find((r) => r.id === "a-private")?.name).toBe("Secret");
  });

  it("DELETE addresses (session user, id) and only deletes that user's row", async () => {
    const res = await deleteCategory(jsonReq("DELETE", {}), params("cat-food"));

    expect(res.status).toBe(200);
    expect(fake.state.calls[0]).toMatchObject({
      model: "category",
      op: "delete",
      arg: { where: { userId_id: { userId: B.userId, id: "cat-food" } } },
    });
    expect(ids(cats(B.userId))).not.toContain("cat-food");
    expect(ids(cats(A.userId))).toContain("cat-food");
  });

  it("DELETE returns 404 for another user's id and deletes nothing", async () => {
    fake.state.tables.category.push({ id: "a-private", userId: A.userId, name: "Secret", color: "#000", icon: "x" });

    const res = await deleteCategory(jsonReq("DELETE", {}), params("a-private"));

    expect(res.status).toBe(404);
    expect(ids(cats(A.userId))).toContain("a-private");
  });

  it("a crafted id cannot widen the scope (the id is only ever the second key part)", async () => {
    const res = await deleteCategory(jsonReq("DELETE", {}), params("cat-food\" OR 1=1"));
    expect(res.status).toBe(404);
    expect(fake.state.calls[0].arg).toEqual({
      where: { userId_id: { userId: B.userId, id: 'cat-food" OR 1=1' } },
    });
    expect(cats(B.userId)).toHaveLength(DEFAULT_CATEGORIES.length);
  });
});

describe("seedDefaultCategories", () => {
  it("inserts every default for the given user with skipDuplicates on by default", async () => {
    await seedDefaultCategories(fake.prisma as never, "user-z");
    expect(fake.state.calls).toHaveLength(1);
    const arg = fake.state.calls[0].arg as { data: Row[]; skipDuplicates: boolean };
    expect(arg.skipDuplicates).toBe(true);
    expect(arg.data.map((d) => d.id).sort()).toEqual(DEFAULT_IDS);
    expect(arg.data.every((d) => d.userId === "user-z")).toBe(true);
  });

  it("staggers createdAt by 1 ms per default so the order is deterministic", async () => {
    await seedDefaultCategories(fake.prisma as never, "user-z");
    const data = (fake.state.calls[0].arg as { data: { id: string; createdAt: Date }[] }).data;
    expect(data.map((d) => d.id)).toEqual(DEFAULT_CATEGORIES.map((c) => c.id));
    const t = data.map((d) => d.createdAt.getTime());
    for (let i = 1; i < t.length; i++) expect(t[i] - t[i - 1]).toBe(1);
  });

  it("strict mode (resets) passes skipDuplicates false", async () => {
    await seedDefaultCategories(fake.prisma as never, "user-z", { skipDuplicates: false });
    expect((fake.state.calls[0].arg as { skipDuplicates: boolean }).skipDuplicates).toBe(false);
  });

  it("is idempotent", async () => {
    await seedDefaultCategories(fake.prisma as never, "user-z");
    await seedDefaultCategories(fake.prisma as never, "user-z");
    expect(cats("user-z")).toHaveLength(DEFAULT_CATEGORIES.length);
  });
});
