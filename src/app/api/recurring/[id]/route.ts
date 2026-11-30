import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { recurringUpdateSchema } from "@/lib/validation";

type Params = { params: Promise<{ id: string }> };

// PATCH /api/recurring/:id
export async function PATCH(req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  const [body, bad] = await parseJson(req, recurringUpdateSchema);
  if (bad) return bad;

  try {
    const recurring = await prisma.recurringTransaction.update({
      where: { id, userId: session.userId },
      data: body,
    });
    return NextResponse.json(recurring);
  } catch (e) {
    return handlePrismaError(e, "recurring.update");
  }
}

// DELETE /api/recurring/:id
export async function DELETE(_req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  try {
    await prisma.recurringTransaction.delete({ where: { id, userId: session.userId } });
    return NextResponse.json({ success: true });
  } catch (e) {
    return handlePrismaError(e, "recurring.delete");
  }
}
