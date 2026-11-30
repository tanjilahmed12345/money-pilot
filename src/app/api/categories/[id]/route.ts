import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { categoryUpdateSchema } from "@/lib/validation";

type Params = { params: Promise<{ id: string }> };

// PATCH /api/categories/:id
export async function PATCH(req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  const [body, bad] = await parseJson(req, categoryUpdateSchema);
  if (bad) return bad;

  try {
    const category = await prisma.category.update({
      where: { userId_id: { userId: session.userId, id } },
      data: body,
    });
    return NextResponse.json(category);
  } catch (e) {
    return handlePrismaError(e, "categories.update");
  }
}

// DELETE /api/categories/:id
export async function DELETE(_req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  try {
    await prisma.category.delete({
      where: { userId_id: { userId: session.userId, id } },
    });
    return NextResponse.json({ success: true });
  } catch (e) {
    return handlePrismaError(e, "categories.delete");
  }
}
