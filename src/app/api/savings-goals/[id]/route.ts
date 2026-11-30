import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { savingsGoalUpdateSchema } from "@/lib/validation";

type Params = { params: Promise<{ id: string }> };

// PATCH /api/savings-goals/:id
export async function PATCH(req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  const [body, bad] = await parseJson(req, savingsGoalUpdateSchema);
  if (bad) return bad;

  try {
    const goal = await prisma.savingsGoal.update({
      where: { id, userId: session.userId },
      data: body,
    });
    return NextResponse.json(goal);
  } catch (e) {
    return handlePrismaError(e, "savings-goals.update");
  }
}

// DELETE /api/savings-goals/:id
export async function DELETE(_req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  try {
    await prisma.savingsGoal.delete({ where: { id, userId: session.userId } });
    return NextResponse.json({ success: true });
  } catch (e) {
    return handlePrismaError(e, "savings-goals.delete");
  }
}
