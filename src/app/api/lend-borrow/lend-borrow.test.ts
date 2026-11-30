/**
 * T22: lend-borrow routes create, update and delete the paired transaction in one database
 * transaction. Mocked prisma (the real-Postgres run lives in the T22 pglite harness).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };
const ID = "3b241101-e2bb-4255-8caf-4136c566a962";

const mocks = vi.hoisted(() => {
  const tx = {
    lendBorrowTransaction: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    transaction: { create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    category: { findFirst: vi.fn() },
  };
  const prisma = { $transaction: vi.fn(), lendBorrowTransaction: { findMany: vi.fn() } };
  return { requireAuth: vi.fn(), tx, prisma };
});

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { POST } from "./route";
import { PATCH, DELETE } from "./[id]/route";
import { pairedTransactionId } from "@/lib/lend-borrow-pair";

const { tx } = mocks;
const PAIR_ID = pairedTransactionId(ID);

const row = (over = {}) => ({ id: ID, userId: "user-me", person: "Rahim", amount: 500, type: "lent", method: "bKash", date: "2026-03-10", note: "", ...over });
const valid = { id: ID, person: "Rahim", amount: 500, type: "lent", method: "bKash", date: "2026-03-10", note: "" };

const req = (method: string, body?: unknown) =>
  new NextRequest("http://localhost/api/lend-borrow", { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });
const params = (id = ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
  mocks.prisma.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
  tx.category.findFirst.mockResolvedValue(null);
  tx.lendBorrowTransaction.create.mockImplementation(async ({ data }: { data: object }) => ({ method: "cash", note: "", ...data }));
  tx.lendBorrowTransaction.findMany.mockResolvedValue([]);
  tx.transaction.findMany.mockResolvedValue([]);
  tx.transaction.updateMany.mockResolvedValue({ count: 1 });
  tx.transaction.deleteMany.mockResolvedValue({ count: 1 });
  tx.lendBorrowTransaction.deleteMany.mockResolvedValue({ count: 1 });
});

const unauth = () => mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);

describe("POST /api/lend-borrow", () => {
  it("creates the entry and its paired transaction in ONE database transaction", async () => {
    const res = await POST(req("POST", valid));
    expect(res.status).toBe(201);
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.lendBorrowTransaction.create).toHaveBeenCalledWith({ data: { ...valid, userId: "user-me" } });
    expect(tx.transaction.create).toHaveBeenCalledWith({
      data: {
        id: PAIR_ID,
        userId: "user-me",
        title: "Lent to Rahim",
        amount: 500,
        type: "expense",
        category: "cat-others",
        date: "2026-03-10",
        notes: "bKash (Lend & Borrow)",
      },
    });
  });

  it("borrowed becomes income; a chosen category is used and kept out of the lend/borrow row", async () => {
    await POST(req("POST", { ...valid, type: "borrowed", note: "rent", category: "cat-food" }));
    const lbData = tx.lendBorrowTransaction.create.mock.calls[0][0].data;
    expect(lbData).not.toHaveProperty("category");
    expect(tx.category.findFirst).not.toHaveBeenCalled();
    expect(tx.transaction.create.mock.calls[0][0].data).toMatchObject({
      type: "income",
      title: "Borrowed from Rahim",
      category: "cat-food",
      notes: "bKash · rent (Lend & Borrow)",
    });
  });

  it("without a category uses the user's Others category (scoped to the user), else cat-others", async () => {
    tx.category.findFirst.mockResolvedValueOnce({ id: "my-others" });
    await POST(req("POST", valid));
    expect(tx.category.findFirst.mock.calls[0][0].where).toEqual({ userId: "user-me", name: { equals: "Others", mode: "insensitive" } });
    expect(tx.transaction.create.mock.calls[0][0].data.category).toBe("my-others");
  });

  it("generates the id server-side when the client sends none and derives the pair from it", async () => {
    const { id: _omit, ...noId } = valid;
    void _omit;
    await POST(req("POST", noId));
    const id = tx.lendBorrowTransaction.create.mock.calls[0][0].data.id as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(tx.transaction.create.mock.calls[0][0].data.id).toBe(pairedTransactionId(id));
  });

  it("applies the same defaults as the table for a missing method and note", async () => {
    await POST(req("POST", { person: "A", amount: 1, type: "lent", date: "2026-03-10", id: ID }));
    expect(tx.transaction.create.mock.calls[0][0].data.notes).toBe("cash (Lend & Borrow)");
  });

  it("a failure creating the pair surfaces as an error (the database transaction rolls both back)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    tx.transaction.create.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002" }));
    expect((await POST(req("POST", valid))).status).toBe(409);
    tx.transaction.create.mockRejectedValueOnce(new Error("boom"));
    expect((await POST(req("POST", valid))).status).toBe(500);
  });

  it("409 when the entry id already exists, and no pair is attempted", async () => {
    tx.lendBorrowTransaction.create.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002" }));
    expect((await POST(req("POST", valid))).status).toBe(409);
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...valid, userId: "victim" }],
    [{ ...valid, amount: 0 }],
    [{ ...valid, category: "" }],
    [{ ...valid, category: "x".repeat(65) }],
    [{ ...valid, type: "gift" }],
  ])("rejects %j with 400 before any DB call", async (body) => {
    expect((await POST(req("POST", body))).status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("401 without a session", async () => {
    unauth();
    expect((await POST(req("POST", valid))).status).toBe(401);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/lend-borrow/:id", () => {
  beforeEach(() => {
    tx.lendBorrowTransaction.findFirst.mockResolvedValue(row());
    tx.lendBorrowTransaction.update.mockImplementation(async ({ data }: { data: object }) => ({ ...row(), ...data }));
  });

  it("updates the entry and the paired transaction by deterministic id, scoped to the user", async () => {
    const res = await PATCH(req("PATCH", { amount: 750, date: "2026-03-12", person: "Karim", type: "borrowed", note: "back" }), params());
    expect(res.status).toBe(200);
    expect(tx.lendBorrowTransaction.findFirst).toHaveBeenCalledWith({ where: { id: ID, userId: "user-me" } });
    expect(tx.lendBorrowTransaction.update).toHaveBeenCalledWith({
      where: { id: ID, userId: "user-me" },
      data: { amount: 750, date: "2026-03-12", person: "Karim", type: "borrowed", note: "back" },
    });
    expect(tx.transaction.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.transaction.updateMany).toHaveBeenCalledWith({
      where: { id: PAIR_ID, userId: "user-me" },
      data: { title: "Borrowed from Karim", type: "income", amount: 750, date: "2026-03-12", notes: "bKash · back (Lend & Borrow)" },
    });
    expect(tx.transaction.findMany).not.toHaveBeenCalled(); // no legacy search needed
  });

  it("a category-only edit recategorises the pair and does not write the entry", async () => {
    const res = await PATCH(req("PATCH", { category: "cat-food" }), params());
    expect(res.status).toBe(200);
    expect(tx.lendBorrowTransaction.update).not.toHaveBeenCalled();
    expect(tx.transaction.updateMany).toHaveBeenCalledWith({ where: { id: PAIR_ID, userId: "user-me" }, data: { category: "cat-food" } });
  });

  it("404 for an entry that is not the user's, and writes nothing", async () => {
    tx.lendBorrowTransaction.findFirst.mockResolvedValue(null);
    expect((await PATCH(req("PATCH", { amount: 1 }), params("someone-elses"))).status).toBe(404);
    expect(tx.lendBorrowTransaction.update).not.toHaveBeenCalled();
    expect(tx.transaction.updateMany).not.toHaveBeenCalled();
  });

  describe("legacy pair (random id, found by marker + title + type + amount + date)", () => {
    beforeEach(() => tx.transaction.updateMany.mockResolvedValueOnce({ count: 0 }));
    const legacy = (id: string) => ({ id, title: "Lent to Rahim", amount: 500, type: "expense", date: "2026-03-10", notes: "bKash (Lend & Borrow)" });

    it("updates it when exactly one candidate matches, using the entry's OLD values and user scope", async () => {
      tx.transaction.findMany.mockResolvedValue([legacy("old-random-id")]);
      await PATCH(req("PATCH", { amount: 750 }), params());
      const q = tx.transaction.findMany.mock.calls[0][0];
      expect(q.where).toMatchObject({
        userId: "user-me",
        date: "2026-03-10",
        amount: 500,
        type: "expense",
        title: "Lent to Rahim",
        notes: { contains: "(Lend & Borrow)" },
      });
      expect(q.where.id.notIn).toContain(PAIR_ID);
      expect(tx.transaction.updateMany).toHaveBeenLastCalledWith({ where: { id: "old-random-id", userId: "user-me" }, data: { amount: 750 } });
    });

    it("leaves an ambiguous match alone (two look-alikes)", async () => {
      tx.transaction.findMany.mockResolvedValue([legacy("a"), legacy("b")]);
      const res = await PATCH(req("PATCH", { amount: 750 }), params());
      expect(res.status).toBe(200); // the entry itself still updates
      expect(tx.lendBorrowTransaction.update).toHaveBeenCalled();
      expect(tx.transaction.updateMany).toHaveBeenCalledTimes(1); // only the failed deterministic try
    });

    it("leaves it alone when nothing matches", async () => {
      tx.transaction.findMany.mockResolvedValue([]);
      await PATCH(req("PATCH", { amount: 750 }), params());
      expect(tx.transaction.updateMany).toHaveBeenCalledTimes(1);
    });

    // transaction.findMany is used twice: ids present for look-alike pairs (`id.in`) and candidates.
    const stubTx = (present: string[], candidates: unknown[]) =>
      tx.transaction.findMany.mockImplementation(async (a: { where: { id?: { in?: string[] } } }) =>
        a.where.id?.in ? present.map((id) => ({ id })) : candidates
      );
    const twin = { id: "twin", person: "Rahim", type: "lent", amount: 500, date: "2026-03-10" };

    it("looks for look-alike entries by person, type, amount and date, scoped to the user", async () => {
      stubTx([], []);
      await PATCH(req("PATCH", { amount: 750 }), params());
      expect(tx.lendBorrowTransaction.findMany.mock.calls[0][0].where).toEqual({
        userId: "user-me", person: "Rahim", type: "lent", date: "2026-03-10", amount: 500, id: { not: ID },
      });
    });

    it("a look-alike entry whose own pair exists does not block the match, and its pair is excluded", async () => {
      tx.lendBorrowTransaction.findMany.mockResolvedValue([twin]);
      stubTx([pairedTransactionId("twin")], [legacy("old-random-id")]);
      await PATCH(req("PATCH", { amount: 750 }), params());
      expect(tx.transaction.findMany.mock.calls[0][0]).toEqual({
        where: { userId: "user-me", id: { in: [pairedTransactionId("twin")] } }, select: { id: true },
      });
      expect(tx.transaction.findMany.mock.calls[1][0].where.id.notIn).toEqual([PAIR_ID, pairedTransactionId("twin")]);
      expect(tx.transaction.updateMany).toHaveBeenLastCalledWith({ where: { id: "old-random-id", userId: "user-me" }, data: { amount: 750 } });
    });

    // A and B are identical; B is legacy (random-id pair TB) and A's own deterministic pair is missing.
    it("A/B: does not touch the legacy pair that may belong to an identical look-alike entry", async () => {
      tx.lendBorrowTransaction.findMany.mockResolvedValue([twin]);
      stubTx([], [legacy("TB")]);
      const res = await PATCH(req("PATCH", { amount: 750 }), params());
      expect(res.status).toBe(200);
      expect((await res.json()).pairedTransactionId).toBeNull();
      expect(tx.transaction.updateMany).toHaveBeenCalledTimes(1); // only the failed deterministic try
    });

    it("reports which pair it updated (legacy id here; null when untouched)", async () => {
      stubTx([], [legacy("old-random-id")]);
      tx.transaction.updateMany.mockResolvedValueOnce({ count: 1 });
      const res = await PATCH(req("PATCH", { amount: 7 }), params());
      expect((await res.json()).pairedTransactionId).toBe("old-random-id");
    });
  });

  it("401 without a session", async () => {
    unauth();
    expect((await PATCH(req("PATCH", { amount: 1 }), params())).status).toBe(401);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ userId: "victim" }], [{ amount: -1 }]])("rejects %j with 400", async (body) => {
    expect((await PATCH(req("PATCH", body), params())).status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/lend-borrow/:id", () => {
  beforeEach(() => tx.lendBorrowTransaction.findFirst.mockResolvedValue(row()));

  it("deletes the entry and its paired transaction in one database transaction, scoped to the user", async () => {
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, pairedTransactionId: PAIR_ID });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.lendBorrowTransaction.deleteMany).toHaveBeenCalledWith({ where: { id: ID, userId: "user-me" } });
    expect(tx.transaction.deleteMany).toHaveBeenCalledWith({ where: { id: PAIR_ID, userId: "user-me" } });
    expect(tx.transaction.findMany).not.toHaveBeenCalled();
  });

  it("404 and no pair delete for an entry that is not the user's", async () => {
    tx.lendBorrowTransaction.findFirst.mockResolvedValue(null);
    expect((await DELETE(req("DELETE"), params("someone-elses"))).status).toBe(404);
    expect(tx.lendBorrowTransaction.findFirst).toHaveBeenCalledWith({ where: { id: "someone-elses", userId: "user-me" } });
    expect(tx.transaction.deleteMany).not.toHaveBeenCalled();
  });

  it("removes a single legacy match when there is no deterministic pair", async () => {
    tx.transaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    tx.transaction.findMany.mockResolvedValue([{ id: "old-random-id", title: "Lent to Rahim", amount: 500, type: "expense", date: "2026-03-10", notes: "bKash (Lend & Borrow)" }]);
    await DELETE(req("DELETE"), params());
    expect(tx.transaction.deleteMany).toHaveBeenLastCalledWith({ where: { id: "old-random-id", userId: "user-me" } });
  });

  it("A/B: does not delete a legacy pair that may belong to an identical look-alike entry", async () => {
    tx.transaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    tx.lendBorrowTransaction.findMany.mockResolvedValue([{ id: "twin", person: "Rahim", type: "lent", amount: 500, date: "2026-03-10" }]);
    tx.transaction.findMany.mockImplementation(async (a: { where: { id?: { in?: string[] } } }) =>
      a.where.id?.in ? [] : [{ id: "TB", title: "Lent to Rahim", amount: 500, type: "expense", date: "2026-03-10", notes: "bKash (Lend & Borrow)" }]
    );
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(200);
    expect((await res.json()).pairedTransactionId).toBeNull();
    expect(tx.transaction.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("does not delete an ambiguous legacy match", async () => {
    tx.transaction.deleteMany.mockResolvedValueOnce({ count: 0 });
    const l = { title: "Lent to Rahim", amount: 500, type: "expense", date: "2026-03-10", notes: "bKash (Lend & Borrow)" };
    tx.transaction.findMany.mockResolvedValue([{ id: "a", ...l }, { id: "b", ...l }]);
    expect((await DELETE(req("DELETE"), params())).status).toBe(200);
    expect(tx.transaction.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("errors from the pair delete propagate (the transaction rolls back) without leaking details", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    tx.transaction.deleteMany.mockRejectedValueOnce(new Error("postgres://user:pw@host/db"));
    const res = await DELETE(req("DELETE"), params());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/postgres|pw@/);
  });

  it("401 without a session", async () => {
    unauth();
    expect((await DELETE(req("DELETE"), params())).status).toBe(401);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });
});
