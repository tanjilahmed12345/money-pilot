import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const SESSION = { userId: "user-me", email: "me@example.com", name: "Me" };

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  prisma: {
    netWorthSnapshot: { findUnique: vi.fn(), createMany: vi.fn() },
    asset: { aggregate: vi.fn() },
    liability: { aggregate: vi.fn() },
  },
}));

vi.mock("@/lib/auth-api", () => ({ requireAuth: mocks.requireAuth }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { POST } from "./route";

const where = { userId_month: { userId: "user-me", month: "2026-11" } };

function req(query = "?month=2026-11") {
  return new NextRequest(`http://localhost/api/net-worth-snapshots/ensure${query}`, { method: "POST" });
}
const agg = (sum: number | null, count: number) => ({ _sum: { amount: sum }, _count: { _all: count } });
const row = (o: object = {}) => ({
  id: "s1",
  userId: "user-me",
  month: "2026-11",
  assets: 1000,
  liabilities: 250,
  netWorth: 750,
  createdAt: new Date(),
  ...o,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.UTC(2026, 10, 30, 20, 0, 0)));
  mocks.requireAuth.mockResolvedValue([SESSION, null]);
  mocks.prisma.netWorthSnapshot.findUnique.mockResolvedValue(null);
  mocks.prisma.netWorthSnapshot.createMany.mockResolvedValue({ count: 1 });
  mocks.prisma.asset.aggregate.mockResolvedValue(agg(1000, 2));
  mocks.prisma.liability.aggregate.mockResolvedValue(agg(250, 1));
});
afterEach(() => vi.useRealTimers());

describe("POST /api/net-worth-snapshots/ensure", () => {
  it("returns the 401 from requireAuth and touches nothing", async () => {
    mocks.requireAuth.mockResolvedValue([null, NextResponse.json({ error: "Unauthorized" }, { status: 401 })]);
    const res = await POST(req());
    expect(res.status).toBe(401);
    expect(mocks.prisma.netWorthSnapshot.findUnique).not.toHaveBeenCalled();
    expect(mocks.prisma.netWorthSnapshot.createMany).not.toHaveBeenCalled();
  });

  it.each(["", "?month=", "?month=2026-13", "?month=garbage", "?month=2026-11-01", "?month=2030-01", "?month=2020-01"])(
    "rejects month %j with 400 and never queries",
    async (q) => {
      const res = await POST(req(q));
      expect(res.status).toBe(400);
      expect(mocks.prisma.netWorthSnapshot.findUnique).not.toHaveBeenCalled();
      expect(mocks.prisma.asset.aggregate).not.toHaveBeenCalled();
      expect(mocks.prisma.netWorthSnapshot.createMany).not.toHaveBeenCalled();
    }
  );

  it("accepts the client's month when it is one ahead of UTC (UTC+6 user after midnight)", async () => {
    mocks.prisma.netWorthSnapshot.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row({ month: "2026-12" }));
    const res = await POST(req("?month=2026-12"));
    expect(res.status).toBe(201);
    expect(mocks.prisma.netWorthSnapshot.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ month: "2026-12" })] })
    );
  });

  it("creates a snapshot from the user's assets and liabilities, scoped by the session user", async () => {
    mocks.prisma.netWorthSnapshot.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    const res = await POST(req());
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      created: true,
      snapshot: { month: "2026-11", assets: 1000, liabilities: 250, netWorth: 750 },
    });
    expect(mocks.prisma.asset.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "user-me" } }));
    expect(mocks.prisma.liability.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "user-me" } }));
    expect(mocks.prisma.netWorthSnapshot.createMany).toHaveBeenCalledWith({
      data: [{ userId: "user-me", month: "2026-11", assets: 1000, liabilities: 250, netWorth: 750 }],
      skipDuplicates: true,
    });
  });

  it("does not leak ids or userId in the response", async () => {
    mocks.prisma.netWorthSnapshot.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    const body = await (await POST(req())).json();
    expect(Object.keys(body.snapshot).sort()).toEqual(["assets", "liabilities", "month", "netWorth"]);
  });

  it("works with liabilities only (negative net worth)", async () => {
    mocks.prisma.asset.aggregate.mockResolvedValue(agg(null, 0));
    mocks.prisma.liability.aggregate.mockResolvedValue(agg(500, 1));
    mocks.prisma.netWorthSnapshot.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row({ assets: 0, liabilities: 500, netWorth: -500 }));
    const res = await POST(req());
    expect(res.status).toBe(201);
    expect(mocks.prisma.netWorthSnapshot.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ assets: 0, liabilities: 500, netWorth: -500 })] })
    );
  });

  it("rounds summed floats", async () => {
    mocks.prisma.asset.aggregate.mockResolvedValue(agg(0.1 + 0.2, 2));
    mocks.prisma.liability.aggregate.mockResolvedValue(agg(0, 0));
    mocks.prisma.netWorthSnapshot.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
    await POST(req());
    expect(mocks.prisma.netWorthSnapshot.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ assets: 0.3, netWorth: 0.3 })] })
    );
  });

  it("does nothing when the user has no assets and no liabilities", async () => {
    mocks.prisma.asset.aggregate.mockResolvedValue(agg(null, 0));
    mocks.prisma.liability.aggregate.mockResolvedValue(agg(null, 0));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ created: false, snapshot: null });
    expect(mocks.prisma.netWorthSnapshot.createMany).not.toHaveBeenCalled();
  });

  it("is idempotent: an existing snapshot is returned untouched and never recomputed", async () => {
    mocks.prisma.netWorthSnapshot.findUnique.mockResolvedValue(row({ assets: 5, liabilities: 1, netWorth: 4 }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      created: false,
      snapshot: { month: "2026-11", assets: 5, liabilities: 1, netWorth: 4 },
    });
    expect(mocks.prisma.netWorthSnapshot.findUnique).toHaveBeenCalledWith({ where });
    expect(mocks.prisma.asset.aggregate).not.toHaveBeenCalled();
    expect(mocks.prisma.netWorthSnapshot.createMany).not.toHaveBeenCalled();
  });

  it("handles a lost race: createMany skips the duplicate and the winner's row is returned", async () => {
    mocks.prisma.netWorthSnapshot.createMany.mockResolvedValue({ count: 0 });
    mocks.prisma.netWorthSnapshot.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row({ assets: 999, liabilities: 0, netWorth: 999 }));
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      created: false,
      snapshot: { month: "2026-11", assets: 999, liabilities: 0, netWorth: 999 },
    });
  });

  it("two concurrent calls report created:true exactly once", async () => {
    mocks.prisma.netWorthSnapshot.createMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    // Both pre-checks see no row; after the inserts both read back the same stored row.
    mocks.prisma.netWorthSnapshot.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(row());
    const [a, b] = await Promise.all([POST(req()), POST(req())]);
    const created = [(await a.json()).created, (await b.json()).created];
    expect(created.filter(Boolean)).toHaveLength(1);
  });

  it("returns a generic 500 without leaking details when the database fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prisma.netWorthSnapshot.findUnique.mockRejectedValue(new Error("connection string postgres://secret"));
    const res = await POST(req());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    spy.mockRestore();
  });
});
