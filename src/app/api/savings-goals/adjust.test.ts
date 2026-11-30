import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  prisma: {
    savingsGoal: {
      updateMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { POST } from "./[id]/adjust/route";
import { LIMITS } from "@/lib/validation";

const goal = (savedAmount: number) => ({ id: "g1", userId: "user-me", name: "Trip", savedAmount });

function req(body: unknown) {
  return new NextRequest("http://localhost/api/savings-goals/g1/adjust", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}
const params = (id = "g1") => ({ params: Promise.resolve({ id }) });
const { updateMany, findFirst } = mocks.prisma.savingsGoal;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
});

describe("POST /api/savings-goals/:id/adjust", () => {
  it("returns the 401 from requireAuth and touches nothing", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    const res = await POST(req({ delta: 5 }), params());
    expect(res.status).toBe(401);
    expect(updateMany).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it.each([
    [{}],
    [{ delta: "5" }],
    [{ delta: null }],
    [{ delta: 1e13 }],
    [{ delta: -1e13 }],
    [{ delta: 5, userId: "victim" }],
    [{ delta: 5, savedAmount: 999 }],
    [{ delta: 5, id: "other" }],
    ["not json"],
  ])("rejects %j with 400 before any DB call", async (body) => {
    const res = await POST(req(body), params());
    expect(res.status).toBe(400);
    expect(updateMany).not.toHaveBeenCalled();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("rejects non-finite deltas (Infinity serialises to null)", async () => {
    const res = await POST(req('{"delta":1e999}'), params());
    expect(res.status).toBe(400);
    expect(updateMany).not.toHaveBeenCalled();
  });

  describe("deposit (delta > 0)", () => {
    it("uses one atomic increment scoped by id and the session user", async () => {
      updateMany.mockResolvedValue({ count: 1 });
      findFirst.mockResolvedValue(goal(350.5));
      const res = await POST(req({ delta: 250.5 }), params());
      expect(res.status).toBe(200);
      expect((await res.json()).savedAmount).toBe(350.5);
      expect(updateMany).toHaveBeenCalledTimes(1);
      expect(updateMany).toHaveBeenCalledWith({
        where: { id: "g1", userId: "user-me", savedAmount: { lte: LIMITS.maxAmount - 250.5 } },
        data: { savedAmount: { increment: 250.5 } },
      });
      // never an absolute, client-computed write
      expect(mocks.prisma.savingsGoal.update).not.toHaveBeenCalled();
      expect(findFirst).toHaveBeenCalledWith({ where: { id: "g1", userId: "user-me" } });
    });

    it("404 when the goal is not found for this user (someone else's id looks the same)", async () => {
      updateMany.mockResolvedValue({ count: 0 });
      findFirst.mockResolvedValue(null);
      const res = await POST(req({ delta: 5 }), params("someone-elses"));
      expect(res.status).toBe(404);
      expect(findFirst).toHaveBeenCalledWith({
        where: { id: "someone-elses", userId: "user-me" },
        select: { id: true },
      });
    });

    it("400 when the result would exceed the amount cap", async () => {
      updateMany.mockResolvedValue({ count: 0 });
      findFirst.mockResolvedValue({ id: "g1" });
      const res = await POST(req({ delta: 10 }), params());
      expect(res.status).toBe(400);
    });
  });

  describe("withdrawal (delta < 0)", () => {
    it("decrements atomically when enough is saved", async () => {
      updateMany.mockResolvedValueOnce({ count: 1 });
      findFirst.mockResolvedValue(goal(60));
      const res = await POST(req({ delta: -40 }), params());
      expect(res.status).toBe(200);
      expect((await res.json()).savedAmount).toBe(60);
      expect(updateMany).toHaveBeenCalledTimes(1);
      expect(updateMany).toHaveBeenCalledWith({
        where: { id: "g1", userId: "user-me", savedAmount: { gte: 40 } },
        data: { savedAmount: { decrement: 40 } },
      });
    });

    it("clamps at 0 when more than the balance is withdrawn (never negative)", async () => {
      updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
      findFirst.mockResolvedValue(goal(0));
      const res = await POST(req({ delta: -10_000 }), params());
      expect(res.status).toBe(200);
      expect((await res.json()).savedAmount).toBe(0);
      expect(updateMany).toHaveBeenNthCalledWith(1, {
        where: { id: "g1", userId: "user-me", savedAmount: { gte: 10_000 } },
        data: { savedAmount: { decrement: 10_000 } },
      });
      expect(updateMany).toHaveBeenNthCalledWith(2, {
        where: { id: "g1", userId: "user-me", savedAmount: { lt: 10_000 } },
        data: { savedAmount: 0 },
      });
    });

    it("every statement is scoped by userId (no unscoped update, no read-modify-write)", async () => {
      updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
      findFirst.mockResolvedValue(goal(0));
      await POST(req({ delta: -5 }), params());
      for (const [arg] of updateMany.mock.calls) {
        expect(arg.where.userId).toBe("user-me");
        expect(arg.where.id).toBe("g1");
      }
      expect(mocks.prisma.savingsGoal.update).not.toHaveBeenCalled();
    });

    it("retries when a concurrent write slips between the two statements", async () => {
      updateMany
        .mockResolvedValueOnce({ count: 0 }) // not enough ...
        .mockResolvedValueOnce({ count: 0 }) // ... but now enough (a deposit landed)
        .mockResolvedValueOnce({ count: 1 }); // second attempt decrements
      findFirst.mockResolvedValueOnce({ id: "g1" }).mockResolvedValue(goal(20));
      const res = await POST(req({ delta: -30 }), params());
      expect(res.status).toBe(200);
      expect(updateMany).toHaveBeenCalledTimes(3);
    });

    it("404 when the goal does not exist for this user", async () => {
      updateMany.mockResolvedValue({ count: 0 });
      findFirst.mockResolvedValue(null);
      const res = await POST(req({ delta: -5 }), params());
      expect(res.status).toBe(404);
    });

    it("503 (transient, not a silent success) if it keeps losing the race", async () => {
      updateMany.mockResolvedValue({ count: 0 });
      findFirst.mockResolvedValue({ id: "g1" });
      const res = await POST(req({ delta: -5 }), params());
      expect(res.status).toBe(503);
      expect(updateMany).toHaveBeenCalledTimes(6);
    });
  });

  it("delta 0 is a scoped no-op that returns the goal", async () => {
    findFirst.mockResolvedValue(goal(10));
    const res = await POST(req({ delta: 0 }), params());
    expect(res.status).toBe(200);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("maps a database error to a generic 500", async () => {
    updateMany.mockRejectedValue(new Error("connection refused: postgres://user:secret@db"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST(req({ delta: 5 }), params());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    spy.mockRestore();
  });
});
