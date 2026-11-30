import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError } from "@/lib/api-utils";

type Params = { params: Promise<{ id: string }> };

// DELETE /api/budgets/:id
export async function DELETE(_req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  try {
    await prisma.budget.delete({ where: { id, userId: session.userId } });
    return NextResponse.json({ success: true });
  } catch (e) {
    return handlePrismaError(e, "budgets.delete");
  }
}
