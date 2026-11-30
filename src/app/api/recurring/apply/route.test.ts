import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { occurrenceId } from "@/lib/recurring-apply";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };
const RID = "0b0f6c1e-5d0a-4a4e-9c53-3d5a0d8f1a11";

const mocks = vi.hoisted(() => {
  const tx = {
    recurringTransaction: { findMany: vi.fn(), updateMany: vi.fn() },
    transaction: { createMany: vi.fn(), findMany: vi.fn() },
  };
  return {
    requireAuth: vi.fn(),
    tx,
    prisma: { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) },
  };
});

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { POST } from "./route";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/recurring/apply", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const item = (o: object = {}) => ({
  id: RID,
  userId: "user-me",
  title: "Rent",
  amount: 15000,
  type: "expense",
  category: "cat-bills",
  notes: "",
  frequency: "monthly",
  startDate: "2026-01-15",
  nextDueDate: "2026-09-15",
  paused: false,
  tag: "bill",
  ...o,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 30, 20, 0, 0))); // server UTC date 2026-11-30
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
  mocks.prisma.$transaction.mockImplementation(async (fn: (t: typeof mocks.tx) => unknown) => fn(mocks.tx));
  mocks.tx.recurringTransaction.findMany.mockResolvedValue([item()]);
  mocks.tx.recurringTransaction.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.transaction.createMany.mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
  mocks.tx.transaction.findMany.mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("POST /api/recurring/apply: request validation", () => {
  it("returns the 401 from requireAuth and touches nothing", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    const res = await POST(req({ today: "2026-11-30" }));
    expect(res.status).toBe(401);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["missing today", {}],
    ["null today", { today: null }],
    ["malformed today", { today: "30-11-2026" }],
    ["impossible date", { today: "2026-02-30" }],
    ["timestamp", { today: "2026-11-30T10:00:00Z" }],
    ["number", { today: 20261130 }],
    ["unknown field (userId)", { today: "2026-11-30", userId: "someone-else" }],
    ["forceId not a uuid", { today: "2026-11-30", forceId: "abc" }],
    ["dueDate without forceId", { today: "2026-11-30", dueDate: "2026-11-30" }],
    ["bad dueDate", { today: "2026-11-30", forceId: RID, dueDate: "nope" }],
  ])("400 for %s", async (_name, body) => {
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(["2026-12-05", "2026-11-20", "2027-11-30", "2025-11-30"])("400 when today=%s is not near the server date", async (today) => {
    const res = await POST(req({ today }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.issues[0].path).toBe("today");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("accepts the client date one day ahead of UTC (Bangladesh after 18:00 UTC)", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([]);
    const res = await POST(req({ today: "2026-12-01" }));
    expect(res.status).toBe(200);
  });

  it("400 for invalid JSON and an empty body", async () => {
    expect((await POST(req("{nope"))).status).toBe(400);
    expect((await POST(req(""))).status).toBe(400);
  });
});

describe("POST /api/recurring/apply: catch-up", () => {
  it("creates one transaction per missed occurrence, dated on that occurrence", async () => {
    const res = await POST(req({ today: "2026-11-30" }));
    expect(res.status).toBe(200);

    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    const { data, skipDuplicates } = mocks.tx.transaction.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(data.map((d: { date: string }) => d.date)).toEqual(["2026-09-15", "2026-10-15", "2026-11-15"]);
    expect(data.map((d: { id: string }) => d.id)).toEqual(
      ["2026-09-15", "2026-10-15", "2026-11-15"].map((d) => occurrenceId("user-me", RID, d))
    );
    for (const d of data) {
      expect(d).toMatchObject({
        userId: "user-me",
        title: "Rent",
        amount: 15000,
        type: "expense",
        category: "cat-bills",
        notes: "Auto-recurring transaction",
      });
    }
  });

  it("keeps existing notes and appends the auto-recurring marker", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ notes: "flat 4B" })]);
    await POST(req({ today: "2026-11-30" }));
    const { data } = mocks.tx.transaction.createMany.mock.calls[0][0];
    expect(data[0].notes).toBe("flat 4B (auto-recurring)");
  });

  it("advances nextDueDate with an optimistic lock on the value it read", async () => {
    await POST(req({ today: "2026-11-30" }));
    expect(mocks.tx.recurringTransaction.updateMany).toHaveBeenCalledWith({
      where: { id: RID, userId: "user-me", paused: false, nextDueDate: "2026-09-15" },
      data: { nextDueDate: "2026-12-15" },
    });
  });

  it("locks on null when nextDueDate is missing and repairs it from startDate", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ nextDueDate: null, startDate: "2026-11-30" })]);
    await POST(req({ today: "2026-11-30" }));
    expect(mocks.tx.recurringTransaction.updateMany).toHaveBeenCalledWith({
      where: { id: RID, userId: "user-me", paused: false, nextDueDate: null },
      data: { nextDueDate: "2026-12-30" },
    });
    expect(mocks.tx.transaction.createMany.mock.calls[0][0].data.map((d: { date: string }) => d.date)).toEqual(["2026-11-30"]);
  });

  it("a malformed stored nextDueDate is replaced, not trusted", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ nextDueDate: "2026-02-30", startDate: "2026-11-30" })]);
    await POST(req({ today: "2026-11-30" }));
    expect(mocks.tx.recurringTransaction.updateMany.mock.calls[0][0].where.nextDueDate).toBe("2026-02-30");
    expect(mocks.tx.transaction.createMany.mock.calls[0][0].data).toHaveLength(1);
  });

  it("31st anchor: Jan 31 series applies Feb 28 and Mar 31 on their own dates", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([
      item({ startDate: "2026-01-31", nextDueDate: "2026-01-31" }),
    ]);
    vi.setSystemTime(new Date(Date.UTC(2026, 2, 31, 12, 0, 0)));
    await POST(req({ today: "2026-03-31" }));
    expect(mocks.tx.transaction.createMany.mock.calls[0][0].data.map((d: { date: string }) => d.date)).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
    ]);
    expect(mocks.tx.recurringTransaction.updateMany.mock.calls[0][0].data.nextDueDate).toBe("2026-04-30");
  });

  it("only asks the database for this user's non-paused items", async () => {
    await POST(req({ today: "2026-11-30" }));
    expect(mocks.tx.recurringTransaction.findMany.mock.calls[0][0].where).toEqual({ userId: "user-me", paused: false });
  });

  it("skips a paused row even if it slipped through the query", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ paused: true })]);
    const res = await POST(req({ today: "2026-11-30" }));
    expect(await res.json()).toEqual({ transactions: [], recurring: [], applied: 0, truncated: [], skipped: [] });
    expect(mocks.tx.recurringTransaction.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });

  it("does nothing for items that are not due yet", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ nextDueDate: "2026-12-15" })]);
    const res = await POST(req({ today: "2026-11-30" }));
    expect(await res.json()).toEqual({ transactions: [], recurring: [], applied: 0, truncated: [], skipped: [] });
    expect(mocks.tx.recurringTransaction.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });

  it("when the lock is lost (another call advanced it) it inserts nothing", async () => {
    mocks.tx.recurringTransaction.updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(req({ today: "2026-11-30" }));
    expect(res.status).toBe(200);
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
    expect((await res.json()).applied).toBe(0);
  });

  it("reports applied from createMany and returns the rows read back, scoped to the user", async () => {
    const rows = [{ id: "t1" }, { id: "t2" }, { id: "t3" }];
    // The squat check (no userId in where) finds nothing taken; the read-back returns the rows.
    mocks.tx.transaction.findMany.mockImplementation(async ({ where }: { where: { userId?: string } }) =>
      where.userId === undefined ? [] : rows
    );
    mocks.tx.recurringTransaction.findMany
      .mockResolvedValueOnce([item()])
      .mockResolvedValueOnce([item({ nextDueDate: "2026-12-15" })]);
    const res = await POST(req({ today: "2026-11-30" }));
    const body = await res.json();
    expect(body.applied).toBe(3);
    expect(body.transactions).toEqual(rows);
    expect(body.recurring[0].nextDueDate).toBe("2026-12-15");
    expect(mocks.tx.transaction.findMany.mock.calls[1][0].where.userId).toBe("user-me");
    expect(mocks.tx.recurringTransaction.findMany.mock.calls[1][0].where.userId).toBe("user-me");
  });

  it("applied counts only rows that were really inserted (skipDuplicates) when the user already owns the rest", async () => {
    mocks.tx.transaction.createMany.mockResolvedValue({ count: 1 });
    // The user's own rows exist for every planned id (e.g. due date was edited back).
    mocks.tx.transaction.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({ id, userId: "user-me" }))
    );
    const res = await POST(req({ today: "2026-11-30" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.applied).toBe(1);
    expect(body.skipped).toEqual([]);
  });

  it("caps at 24 per item, applies the oldest, and reports truncation", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([
      item({ frequency: "daily", startDate: "2026-10-01", nextDueDate: "2026-10-01" }),
    ]);
    const body = await (await POST(req({ today: "2026-11-30" }))).json();
    const { data } = mocks.tx.transaction.createMany.mock.calls[0][0];
    expect(data).toHaveLength(24);
    expect(data[0].date).toBe("2026-10-01");
    expect(data[23].date).toBe("2026-10-24");
    expect(mocks.tx.recurringTransaction.updateMany.mock.calls[0][0].data.nextDueDate).toBe("2026-10-25");
    expect(body.truncated).toEqual([RID]);
  });

  it("handles several items in one transaction with one claim each", async () => {
    const r2 = "7c2f6c1e-5d0a-4a4e-9c53-3d5a0d8f1a22";
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([
      item(),
      item({ id: r2, title: "Salary", type: "income", nextDueDate: "2026-11-30", startDate: "2026-11-30" }),
    ]);
    await POST(req({ today: "2026-11-30" }));
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.tx.recurringTransaction.updateMany).toHaveBeenCalledTimes(2);
    expect(mocks.tx.transaction.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.tx.transaction.createMany.mock.calls[0][0].data).toHaveLength(4);
  });
});

describe("POST /api/recurring/apply: squatted occurrence ids", () => {
  const ids = ["2026-09-15", "2026-10-15", "2026-11-15"].map((d) => occurrenceId("user-me", RID, d));
  const R2 = "7c2f6c1e-5d0a-4a4e-9c53-3d5a0d8f1a22";
  const second = () =>
    item({ id: R2, title: "Salary", type: "income", nextDueDate: "2026-11-30", startDate: "2026-11-30" });
  const id2 = occurrenceId("user-me", R2, "2026-11-30");

  /** Rows other accounts (or this one) already hold; answers the squat check by id. */
  const existing = (rows: { id: string; userId: string }[]) =>
    mocks.tx.transaction.findMany.mockImplementation(async ({ where }: { where: { userId?: string; id: { in: string[] } } }) =>
      where.userId === undefined ? rows.filter((r) => where.id.in.includes(r.id)) : []
    );

  it("looks the planned ids up BEFORE claiming, with no userId filter, selecting id and userId", async () => {
    const order: string[] = [];
    mocks.tx.transaction.findMany.mockImplementation(async () => {
      order.push("lookup");
      return [];
    });
    mocks.tx.recurringTransaction.updateMany.mockImplementation(async () => {
      order.push("claim");
      return { count: 1 };
    });
    await POST(req({ today: "2026-11-30" }));
    expect(order.slice(0, 2)).toEqual(["lookup", "claim"]);
    const check = mocks.tx.transaction.findMany.mock.calls[0][0];
    expect(check.where).toEqual({ id: { in: ids } });
    expect(check.select).toEqual({ id: true, userId: true });
  });

  it("one squatted occurrence skips the whole item: no claim, no insert, listed in skipped", async () => {
    existing([{ id: ids[1], userId: "user-other" }]);
    const res = await POST(req({ today: "2026-11-30" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ transactions: [], recurring: [], applied: 0, truncated: [], skipped: [RID] });
    expect(mocks.tx.recurringTransaction.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });

  it("other items still apply normally and the skipped one is excluded from rows and claims", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item(), second()]);
    existing([{ id: ids[2], userId: "user-other" }]);
    const res = await POST(req({ today: "2026-11-30" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.skipped).toEqual([RID]);
    expect(mocks.tx.recurringTransaction.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.tx.recurringTransaction.updateMany.mock.calls[0][0].where.id).toBe(R2);
    const { data } = mocks.tx.transaction.createMany.mock.calls[0][0];
    expect(data.map((d: { id: string }) => d.id)).toEqual([id2]);
    // Read-back only asks for the applied item.
    const readBack = mocks.tx.transaction.findMany.mock.calls[1][0];
    expect(readBack.where).toEqual({ userId: "user-me", id: { in: [id2] } });
    expect(mocks.tx.recurringTransaction.findMany.mock.calls[1][0].where.id).toEqual({ in: [R2] });
  });

  it("the user's own existing rows are not squatted (the item still applies)", async () => {
    existing([{ id: ids[0], userId: "user-me" }]);
    const body = await (await POST(req({ today: "2026-11-30" }))).json();
    expect(body.skipped).toEqual([]);
    expect(mocks.tx.recurringTransaction.updateMany).toHaveBeenCalledTimes(1);
  });

  it("logs the item id and a count only, never the occurrence ids or the other account", async () => {
    existing([
      { id: ids[0], userId: "user-other" },
      { id: ids[1], userId: "user-other" },
    ]);
    await POST(req({ today: "2026-11-30" }));
    const calls = vi.mocked(console.error).mock.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ item: RID, count: 2 });
    const logged = calls.flat().map((a) => JSON.stringify(a)).join(" ");
    for (const id of ids) expect(logged).not.toContain(id);
    expect(logged).not.toContain("user-other");
  });

  it("does not leak the squat in the response beyond the item id", async () => {
    existing([{ id: ids[0], userId: "user-other" }]);
    const text = JSON.stringify(await (await POST(req({ today: "2026-11-30" }))).json());
    expect(text).not.toContain("user-other");
    expect(text).not.toContain("another account");
    for (const id of ids) expect(text).not.toContain(id);
  });

  it("forceId on a squatted occurrence is skipped too", async () => {
    existing([{ id: ids[0], userId: "user-other" }]);
    const res = await POST(req({ today: "2026-11-30", forceId: RID }));
    expect(res.status).toBe(200);
    expect((await res.json()).skipped).toEqual([RID]);
    expect(mocks.tx.recurringTransaction.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });

  it("makes no lookup when nothing is due", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ nextDueDate: "2026-12-15" })]);
    await POST(req({ today: "2026-11-30" }));
    expect(mocks.tx.transaction.findMany).not.toHaveBeenCalled();
  });

  describe("defensive post-insert mismatch (taken after the up-front check)", () => {
    it("a short insert whose missing id is not the user's own row still aborts with a generic 500", async () => {
      mocks.tx.transaction.createMany.mockResolvedValue({ count: 2 });
      mocks.tx.transaction.findMany
        .mockResolvedValueOnce([]) // up-front check: nothing taken yet
        .mockResolvedValueOnce([{ id: ids[0] }, { id: ids[1] }]); // own rows: the third is gone
      const res = await POST(req({ today: "2026-11-30" }));
      expect(res.status).toBe(500);
      const text = JSON.stringify(await res.json());
      expect(text).not.toContain("another account");
      expect(text).not.toContain(ids[2]);
      const logged = vi.mocked(console.error).mock.calls.flat().map((a) => JSON.stringify(a)).join(" ");
      expect(logged).toContain("rolling back");
      expect(logged).toContain(RID);
      for (const id of ids) expect(logged).not.toContain(id);
    });

    it("the rejection is an OccurrenceIdTakenError surfacing from the transaction callback", async () => {
      mocks.tx.transaction.createMany.mockResolvedValue({ count: 0 });
      mocks.tx.transaction.findMany.mockResolvedValue([]);
      let thrown: unknown;
      mocks.prisma.$transaction.mockImplementation(async (fn: (t: typeof mocks.tx) => unknown) => {
        try {
          return await fn(mocks.tx);
        } catch (e) {
          thrown = e;
          throw e;
        }
      });
      await POST(req({ today: "2026-11-30" }));
      expect((thrown as Error).name).toBe("OccurrenceIdTakenError");
    });
  });
});

describe("POST /api/recurring/apply: forceId", () => {
  const body = { today: "2026-11-30", forceId: RID };

  it("looks the item up scoped to the user and 404s for someone else's item", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([]);
    const res = await POST(req(body));
    expect(res.status).toBe(404);
    expect(mocks.tx.recurringTransaction.findMany.mock.calls[0][0].where).toEqual({ userId: "user-me", id: RID });
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });

  it("applies a single occurrence dated today, id from (item, due date), advances one period", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ nextDueDate: "2026-12-15" })]); // early apply
    await POST(req(body));
    const { data } = mocks.tx.transaction.createMany.mock.calls[0][0];
    expect(data).toEqual([
      expect.objectContaining({
        id: occurrenceId("user-me", RID, "2026-12-15"),
        date: "2026-11-30",
        notes: "Recurring transaction",
        userId: "user-me",
      }),
    ]);
    expect(mocks.tx.recurringTransaction.updateMany).toHaveBeenCalledWith({
      where: { id: RID, userId: "user-me", paused: false, nextDueDate: "2026-12-15" },
      data: { nextDueDate: "2027-01-15" },
    });
  });

  it("applies one occurrence only even when several are overdue", async () => {
    await POST(req(body)); // nextDueDate 2026-09-15
    expect(mocks.tx.transaction.createMany.mock.calls[0][0].data).toHaveLength(1);
    expect(mocks.tx.recurringTransaction.updateMany.mock.calls[0][0].data.nextDueDate).toBe("2026-10-15");
  });

  it("a stale click (dueDate no longer matches) is a no-op", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ nextDueDate: "2026-10-15" })]);
    const res = await POST(req({ ...body, dueDate: "2026-09-15" }));
    expect(res.status).toBe(200);
    expect((await res.json()).applied).toBe(0);
    expect(mocks.tx.recurringTransaction.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });

  it("a matching dueDate applies", async () => {
    await POST(req({ ...body, dueDate: "2026-09-15" }));
    expect(mocks.tx.transaction.createMany).toHaveBeenCalledTimes(1);
  });

  it("a paused item is not applied", async () => {
    mocks.tx.recurringTransaction.findMany.mockResolvedValue([item({ paused: true })]);
    const res = await POST(req(body));
    expect(res.status).toBe(200);
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });

  it("losing the lock on a double-click inserts nothing the second time", async () => {
    mocks.tx.recurringTransaction.updateMany.mockResolvedValue({ count: 0 });
    await POST(req(body));
    expect(mocks.tx.transaction.createMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/recurring/apply: failures", () => {
  it("returns a generic 500 and leaks no details when the database fails", async () => {
    mocks.prisma.$transaction.mockRejectedValue(Object.assign(new Error("secret connection string"), { code: "P1001" }));
    const res = await POST(req({ today: "2026-11-30" }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});
