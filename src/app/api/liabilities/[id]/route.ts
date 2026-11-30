import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { liabilityUpdateSchema } from "@/lib/validation";
import { liabilityToClient } from "@/lib/liability-type";

type Params = { params: Promise<{ id: string }> };

// PATCH /api/liabilities/:id
export async function PATCH(req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  const [body, bad] = await parseJson(req, liabilityUpdateSchema);
  if (bad) return bad;

  try {
    const liability = await prisma.liability.update({
      where: { id, userId: session.userId },
      data: body,
    });
    return NextResponse.json(liabilityToClient(liability));
  } catch (e) {
    return handlePrismaError(e, "liabilities.update");
  }
}

// DELETE /api/liabilities/:id
export async function DELETE(_req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  try {
    await prisma.liability.delete({ where: { id, userId: session.userId } });
    return NextResponse.json({ success: true });
  } catch (e) {
    return handlePrismaError(e, "liabilities.delete");
  }
}
