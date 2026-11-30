import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { demoDataRemoveSchema } from "@/lib/validation";
import { DEMO_GOAL_SUFFIX, DEMO_NOTES_MARKERS } from "@/lib/demo-data";

// POST /api/demo-data/remove — delete the signed-in user's demo rows in one database transaction.
// Everything is scoped by session.userId. Transactions are matched by the demo notes marker only,
// goals by the named ids AND the demo name suffix, budgets by the named ids. Nothing else is touched.
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, demoDataRemoveSchema);
  if (bad) return bad;

  const userId = session.userId;
  try {
    const [transactions, budgets, goals] = await prisma.$transaction([
      prisma.transaction.deleteMany({
        where: { userId, notes: { in: [...DEMO_NOTES_MARKERS] } },
      }),
      prisma.budget.deleteMany({
        where: { userId, id: { in: body.budgetIds } },
      }),
      prisma.savingsGoal.deleteMany({
        where: { userId, id: { in: body.goalIds }, name: { endsWith: DEMO_GOAL_SUFFIX } },
      }),
    ]);
    return NextResponse.json({
      transactions: transactions.count,
      budgets: budgets.count,
      goals: goals.count,
    });
  } catch (e) {
    return handlePrismaError(e, "demo-data.remove");
  }
}
