import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { transactionCreateSchema } from "@/lib/validation";

// GET /api/transactions
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  const transactions = await prisma.transaction.findMany({
    where: { userId: session.userId },
    orderBy: { date: "desc" },
  });
  return NextResponse.json(transactions);
}

// POST /api/transactions
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, transactionCreateSchema);
  if (bad) return bad;

  try {
    const transaction = await prisma.transaction.create({
      data: { ...body, userId: session.userId },
    });
    return NextResponse.json(transaction, { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "transactions.create");
  }
}

// DELETE /api/transactions — clear all for this user
export async function DELETE() {
  const [session, err] = await requireAuth();
  if (err) return err;

  await prisma.transaction.deleteMany({ where: { userId: session.userId } });
  return NextResponse.json({ success: true });
}
