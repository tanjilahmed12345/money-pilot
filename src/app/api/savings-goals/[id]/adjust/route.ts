import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { LIMITS, savingsGoalAdjustSchema } from "@/lib/validation";

type Params = { params: Promise<{ id: string }> };

// A concurrent writer can slip between the two statements of a withdrawal; retry a few times.
const MAX_ATTEMPTS = 3;

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

/**
 * Apply a withdrawal of `amount` (> 0), clamping at 0, without a read-modify-write race.
 * Each statement is a single atomic UPDATE guarded in its WHERE clause:
 *   1. enough saved: decrement by `amount`
 *   2. not enough saved: set to 0
 * Returns false only if neither matched (the row vanished or changed between the statements).
 */
async function withdraw(id: string, userId: string, amount: number): Promise<boolean> {
  const dec = await prisma.savingsGoal.updateMany({
    where: { id, userId, savedAmount: { gte: amount } },
    data: { savedAmount: { decrement: amount } },
  });
  if (dec.count > 0) return true;
  const zero = await prisma.savingsGoal.updateMany({
    where: { id, userId, savedAmount: { lt: amount } },
    data: { savedAmount: 0 },
  });
  return zero.count > 0;
}

// POST /api/savings-goals/:id/adjust  { delta }  (positive = deposit, negative = withdrawal)
export async function POST(req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  const [body, bad] = await parseJson(req, savingsGoalAdjustSchema);
  if (bad) return bad;

  const { delta } = body;
  const where = { id, userId: session.userId };

  try {
    if (delta > 0) {
      // Keep the stored amount inside the same cap the PATCH schema enforces.
      const res = await prisma.savingsGoal.updateMany({
        where: { ...where, savedAmount: { lte: LIMITS.maxAmount - delta } },
        data: { savedAmount: { increment: delta } },
      });
      if (res.count === 0) {
        const exists = await prisma.savingsGoal.findFirst({ where, select: { id: true } });
        if (!exists) return notFound();
        return NextResponse.json({ error: "Saved amount would be too large" }, { status: 400 });
      }
    } else if (delta < 0) {
      let applied = false;
      for (let i = 0; i < MAX_ATTEMPTS && !applied; i++) {
        applied = await withdraw(id, session.userId, -delta);
        if (!applied) {
          const exists = await prisma.savingsGoal.findFirst({ where, select: { id: true } });
          if (!exists) return notFound();
        }
      }
      if (!applied) {
        // Transient contention, not a conflict in the data: 503 lets the client Retry.
        return NextResponse.json({ error: "Savings goal is being updated, try again" }, { status: 503 });
      }
    } else {
      const exists = await prisma.savingsGoal.findFirst({ where, select: { id: true } });
      if (!exists) return notFound();
    }

    const goal = await prisma.savingsGoal.findFirst({ where });
    if (!goal) return notFound();
    return NextResponse.json(goal);
  } catch (e) {
    return handlePrismaError(e, "savings-goals.adjust");
  }
}
