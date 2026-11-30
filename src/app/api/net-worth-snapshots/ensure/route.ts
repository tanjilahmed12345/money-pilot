import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError } from "@/lib/api-utils";
import { isPlausibleClientMonth, roundMoney } from "@/lib/net-worth-snapshot";

function snapshotView(s: { month: string; assets: number; liabilities: number; netWorth: number }) {
  return { month: s.month, assets: s.assets, liabilities: s.liabilities, netWorth: s.netWorth };
}

/**
 * POST /api/net-worth-snapshots/ensure?month=YYYY-MM
 *
 * Idempotently makes sure the session user has a snapshot for `month` (the
 * client's local current month; the server runs in UTC). It never overwrites
 * an existing snapshot: that is what POST /api/net-worth-snapshots does.
 *
 * - 200 { created: false, snapshot } when one already exists (or null when the
 *   user has no assets and no liabilities, so there is nothing to record).
 * - 201 { created: true, snapshot } when it was created from the user's current
 *   assets and liabilities.
 *
 * Concurrent calls are safe: the unique (userId, month) constraint plus
 * `skipDuplicates` means exactly one insert wins and the rest are no-ops.
 */
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const month = req.nextUrl.searchParams.get("month") ?? "";
  if (!isPlausibleClientMonth(month)) {
    return NextResponse.json(
      { error: "Invalid request", issues: [{ path: "month", message: "Must be the current month in YYYY-MM format" }] },
      { status: 400 }
    );
  }

  const userId = session.userId;
  try {
    const existing = await prisma.netWorthSnapshot.findUnique({
      where: { userId_month: { userId, month } },
    });
    if (existing) {
      return NextResponse.json({ created: false, snapshot: snapshotView(existing) });
    }

    const [assetAgg, liabilityAgg] = await Promise.all([
      prisma.asset.aggregate({ where: { userId }, _sum: { amount: true }, _count: { _all: true } }),
      prisma.liability.aggregate({ where: { userId }, _sum: { amount: true }, _count: { _all: true } }),
    ]);
    if (assetAgg._count._all === 0 && liabilityAgg._count._all === 0) {
      return NextResponse.json({ created: false, snapshot: null });
    }

    const assets = roundMoney(assetAgg._sum.amount ?? 0);
    const liabilities = roundMoney(liabilityAgg._sum.amount ?? 0);
    const { count } = await prisma.netWorthSnapshot.createMany({
      data: [{ userId, month, assets, liabilities, netWorth: roundMoney(assets - liabilities) }],
      skipDuplicates: true,
    });

    // Read back so a lost race reports the winner's row, not our own values.
    const stored = await prisma.netWorthSnapshot.findUnique({
      where: { userId_month: { userId, month } },
    });
    if (!stored) return NextResponse.json({ created: false, snapshot: null });
    return NextResponse.json(
      { created: count > 0, snapshot: snapshotView(stored) },
      { status: count > 0 ? 201 : 200 }
    );
  } catch (e) {
    return handlePrismaError(e, "net-worth-snapshots.ensure");
  }
}
