import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { categoryReassignSchema } from "@/lib/validation";
import { planBudgetReassign } from "@/lib/category-usage";

type Params = { params: Promise<{ id: string }> };

// POST /api/categories/:id/reassign — "Move them to <other category> and delete".
// In ONE database transaction: every transaction, recurring item, savings goal and budget of :id moves to
// `toId`, then :id is deleted. Both categories must belong to the signed-in user (404 otherwise);
// everything is scoped by session.userId. A budget whose month the target already budgets is
// dropped (budgets are unique per category+month and the target's own wins).
export async function POST(req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  const [body, bad] = await parseJson(req, categoryReassignSchema);
  if (bad) return bad;
  const { toId } = body;
  if (toId === id) {
    return NextResponse.json({ error: "Choose a different category to move to" }, { status: 400 });
  }

  const userId = session.userId;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const found = await tx.category.findMany({
        where: { userId, id: { in: [id, toId] } },
        select: { id: true },
      });
      if (found.length !== 2) return null;

      const budgets = await tx.budget.findMany({
        where: { userId, category: { in: [id, toId] } },
        select: { id: true, category: true, month: true },
      });
      const plan = planBudgetReassign(budgets, id, toId);

      const transactions = await tx.transaction.updateMany({
        where: { userId, category: id },
        data: { category: toId },
      });
      const recurring = await tx.recurringTransaction.updateMany({
        where: { userId, category: id },
        data: { category: toId },
      });
      const goals = await tx.savingsGoal.updateMany({
        where: { userId, category: id },
        data: { category: toId },
      });
      const dropped = await tx.budget.deleteMany({ where: { userId, id: { in: plan.dropBudgetIds } } });
      const moved = await tx.budget.updateMany({
        where: { userId, id: { in: plan.moveBudgetIds } },
        data: { category: toId },
      });
      await tx.category.delete({ where: { userId_id: { userId, id } } });

      return {
        transactions: transactions.count,
        recurring: recurring.count,
        goals: goals.count,
        budgetsMoved: moved.count,
        budgetsDropped: dropped.count,
      };
    });
    if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (e) {
    return handlePrismaError(e, "categories.reassign");
  }
}
