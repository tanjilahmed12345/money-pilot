import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { recurringCreateSchema } from "@/lib/validation";

// GET /api/recurring
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  const recurring = await prisma.recurringTransaction.findMany({
    where: { userId: session.userId },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json(recurring);
}

// POST /api/recurring
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, recurringCreateSchema);
  if (bad) return bad;

  try {
    const recurring = await prisma.recurringTransaction.create({
      data: { ...body, userId: session.userId },
    });
    return NextResponse.json(recurring, { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "recurring.create");
  }
}
