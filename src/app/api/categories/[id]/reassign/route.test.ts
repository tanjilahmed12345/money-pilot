import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };

const mocks = vi.hoisted(() => {
  const tx = {
    category: { findMany: vi.fn(), delete: vi.fn() },
    budget: { findMany: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
    transaction: { updateMany: vi.fn() },
    recurringTransaction: { updateMany: vi.fn() },
    savingsGoal: { updateMany: vi.fn() },
  };
  return {
    requireAuth: vi.fn(),
    tx,
    prisma: { $transaction: vi.fn() },
  };
});

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { POST } from "./route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
function req(body: unknown) {
  return new NextRequest("http://localhost/api/categories/cat-pets/reassign", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
  mocks.prisma.$transaction.mockImplementation(async (cb: (t: typeof mocks.tx) => unknown) => cb(mocks.tx));
  mocks.tx.category.findMany.mockResolvedValue([{ id: "cat-pets" }, { id: "cat-others" }]);
  mocks.tx.budget.findMany.mockResolvedValue([
    { id: "b1", category: "cat-pets", month: "2026-03" },
    { id: "b2", category: "cat-pets", month: "2026-04" },
    { id: "b3", category: "cat-others", month: "2026-04" },
  ]);
  mocks.tx.transaction.updateMany.mockResolvedValue({ count: 12 });
  mocks.tx.recurringTransaction.updateMany.mockResolvedValue({ count: 2 });
  mocks.tx.savingsGoal.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.budget.deleteMany.mockResolvedValue({ count: 1 });
  mocks.tx.budget.updateMany.mockResolvedValue({ count: 1 });
  mocks.tx.category.delete.mockResolvedValue({});
});

describe("POST /api/categories/:id/reassign", () => {
  it("returns the 401 from requireAuth without touching the database", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    const res = await POST(req({ toId: "cat-others" }), params("cat-pets"));
    expect(res.status).toBe(401);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("moves rows, resolves budget collisions and deletes the category in ONE transaction, scoped by user", async () => {
    const res = await POST(req({ toId: "cat-others" }), params("cat-pets"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ transactions: 12, recurring: 2, goals: 1, budgetsMoved: 1, budgetsDropped: 1 });
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);

    expect(mocks.tx.category.findMany).toHaveBeenCalledWith({
      where: { userId: "user-me", id: { in: ["cat-pets", "cat-others"] } },
      select: { id: true },
    });
    expect(mocks.tx.transaction.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-me", category: "cat-pets" },
      data: { category: "cat-others" },
    });
    expect(mocks.tx.recurringTransaction.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-me", category: "cat-pets" },
      data: { category: "cat-others" },
    });
    expect(mocks.tx.savingsGoal.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-me", category: "cat-pets" },
      data: { category: "cat-others" },
    });
    // b2 collides with the target's own 2026-04 budget (b3): dropped. b1 moves.
    expect(mocks.tx.budget.deleteMany).toHaveBeenCalledWith({ where: { userId: "user-me", id: { in: ["b2"] } } });
    expect(mocks.tx.budget.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-me", id: { in: ["b1"] } },
      data: { category: "cat-others" },
    });
    expect(mocks.tx.category.delete).toHaveBeenCalledWith({
      where: { userId_id: { userId: "user-me", id: "cat-pets" } },
    });
  });

  it("404 and no writes when either category is not the caller's", async () => {
    mocks.tx.category.findMany.mockResolvedValue([{ id: "cat-pets" }]); // target belongs to someone else
    const res = await POST(req({ toId: "cat-theirs" }), params("cat-pets"));
    expect(res.status).toBe(404);
    expect(mocks.tx.transaction.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.savingsGoal.updateMany).not.toHaveBeenCalled();
    expect(mocks.tx.category.delete).not.toHaveBeenCalled();
  });

  it("a failing goal update fails the whole request (500) and the category is not deleted", async () => {
    mocks.tx.savingsGoal.updateMany.mockRejectedValue(new Error("boom"));
    const res = await POST(req({ toId: "cat-others" }), params("cat-pets"));
    expect(res.status).toBe(500);
    expect(mocks.tx.category.delete).not.toHaveBeenCalled();
  });

  it("400 when moving a category onto itself", async () => {
    const res = await POST(req({ toId: "cat-pets" }), params("cat-pets"));
    expect(res.status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["missing toId", {}],
    ["bad toId", { toId: "Not Valid!" }],
    ["unknown key (userId)", { toId: "cat-others", userId: "someone-else" }],
    ["array", []],
  ])("400 for %s", async (_name, body) => {
    const res = await POST(req(body), params("cat-pets"));
    expect(res.status).toBe(400);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("400 for malformed JSON", async () => {
    const res = await POST(req("{nope"), params("cat-pets"));
    expect(res.status).toBe(400);
  });

  it("a database failure inside the transaction answers 500 without leaking details", async () => {
    mocks.tx.transaction.updateMany.mockRejectedValue(new Error("secret row data"));
    const res = await POST(req({ toId: "cat-others" }), params("cat-pets"));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
  });
});
