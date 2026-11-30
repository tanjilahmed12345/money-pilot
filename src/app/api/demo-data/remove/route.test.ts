import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };
const B1 = "3b241101-e2bb-4255-8caf-4136c566a962";
const B2 = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const G1 = "0b1f6c1e-8d64-4a3d-9f0e-0a1d2c3b4e5f";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  prisma: {
    transaction: { deleteMany: vi.fn() },
    budget: { deleteMany: vi.fn() },
    savingsGoal: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { POST } from "./route";

function req(body: unknown) {
  return new NextRequest("http://localhost/api/demo-data/remove", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
  // deleteMany returns a lazy PrismaPromise in real life; the array form of $transaction runs them.
  mocks.prisma.transaction.deleteMany.mockReturnValue("tx-op");
  mocks.prisma.budget.deleteMany.mockReturnValue("budget-op");
  mocks.prisma.savingsGoal.deleteMany.mockReturnValue("goal-op");
  mocks.prisma.$transaction.mockResolvedValue([{ count: 40 }, { count: 2 }, { count: 1 }]);
});

describe("POST /api/demo-data/remove", () => {
  it("returns the 401 from requireAuth before reading the body or touching the DB", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    const res = await POST(req({ budgetIds: [], goalIds: [] }));
    expect(res.status).toBe(401);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.prisma.transaction.deleteMany).not.toHaveBeenCalled();
  });

  it("deletes everything scoped by the session user inside ONE $transaction and returns the counts", async () => {
    const res = await POST(req({ budgetIds: [B1, B2], goalIds: [G1] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ transactions: 40, budgets: 2, goals: 1 });

    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(["tx-op", "budget-op", "goal-op"]);

    expect(mocks.prisma.transaction.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-me", notes: { in: ["Demo data (MoneyPilot sample)", "Demo data"] } },
    });
    expect(mocks.prisma.budget.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-me", id: { in: [B1, B2] } },
    });
    expect(mocks.prisma.savingsGoal.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-me", id: { in: [G1] }, name: { endsWith: " (Demo)" } },
    });
  });

  it("every delete is scoped to the signed-in user, whatever ids the client names", async () => {
    await POST(req({ budgetIds: [B1], goalIds: [G1] }));
    for (const fn of [
      mocks.prisma.transaction.deleteMany,
      mocks.prisma.budget.deleteMany,
      mocks.prisma.savingsGoal.deleteMany,
    ]) {
      expect(fn.mock.calls[0][0].where.userId).toBe("user-me");
    }
  });

  it("with no ids it still removes only marked transactions and never deletes unnamed goals or budgets", async () => {
    await POST(req({ budgetIds: [], goalIds: [] }));
    expect(mocks.prisma.budget.deleteMany.mock.calls[0][0].where.id).toEqual({ in: [] });
    expect(mocks.prisma.savingsGoal.deleteMany.mock.calls[0][0].where.id).toEqual({ in: [] });
    expect(mocks.prisma.transaction.deleteMany.mock.calls[0][0].where.notes).toEqual({
      in: ["Demo data (MoneyPilot sample)", "Demo data"],
    });
  });

  it.each([
    ["userId", "victim"],
    ["transactionIds", [B1]],
    ["notes", "anything"],
    ["bogus", 1],
  ])("rejects an unknown key %s with 400 and never calls prisma", async (key, value) => {
    const res = await POST(req({ budgetIds: [], goalIds: [], [key]: value }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Invalid request body");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.prisma.transaction.deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    ["missing goalIds", { budgetIds: [] }],
    ["missing budgetIds", { goalIds: [] }],
    ["non-uuid budget id", { budgetIds: ["not-a-uuid"], goalIds: [] }],
    ["non-uuid goal id", { budgetIds: [], goalIds: ["g-1"] }],
    ["ids not an array", { budgetIds: B1, goalIds: [] }],
    ["too many budget ids", { budgetIds: Array.from({ length: 21 }, () => B1), goalIds: [] }],
    ["too many goal ids", { budgetIds: [], goalIds: Array.from({ length: 21 }, () => G1) }],
    ["an object body filter", { budgetIds: [{ not: "x" }], goalIds: [] }],
  ])("rejects %s with 400", async (_name, body) => {
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("accepts exactly 20 ids per list", async () => {
    const ids = Array.from({ length: 20 }, () => B1);
    const res = await POST(req({ budgetIds: ids, goalIds: ids }));
    expect(res.status).toBe(200);
  });

  it("rejects invalid JSON and non-object bodies", async () => {
    expect((await POST(req("{oops"))).status).toBe(400);
    expect((await POST(req([]))).status).toBe(400);
    expect((await POST(req("null"))).status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("returns a generic 500 (no details) when the database fails, and a 404-free path stays idempotent", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.$transaction.mockRejectedValueOnce(new Error("connection string secret"));
    const res = await POST(req({ budgetIds: [], goalIds: [] }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    consoleError.mockRestore();

    // Nothing left to delete is a success with zero counts, not an error.
    mocks.prisma.$transaction.mockResolvedValueOnce([{ count: 0 }, { count: 0 }, { count: 0 }]);
    const again = await POST(req({ budgetIds: [], goalIds: [] }));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ transactions: 0, budgets: 0, goals: 0 });
  });
});
