import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { lendBorrowUpdateSchema } from "@/lib/validation";
import { deleteLendBorrowWithPair, updateLendBorrowWithPair } from "@/lib/lend-borrow-server";

type Params = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

// PATCH /api/lend-borrow/:id
// Updates the entry and its paired transaction (amount, date, title, income/expense, notes and,
// when given, category) atomically. Legacy pairs are matched by heuristic (lend-borrow-pair.ts).
export async function PATCH(req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  const [body, bad] = await parseJson(req, lendBorrowUpdateSchema);
  if (bad) return bad;

  try {
    const result = await prisma.$transaction((tx) => updateLendBorrowWithPair(tx, session.userId, id, body));
    // `pairedTransactionId` tells the client which transaction was updated (null: none).
    return result ? NextResponse.json({ ...result.item, pairedTransactionId: result.pairedTransactionId }) : notFound();
  } catch (e) {
    return handlePrismaError(e, "lend-borrow.update");
  }
}

// DELETE /api/lend-borrow/:id
// Removes the entry and its paired transaction atomically.
export async function DELETE(_req: NextRequest, { params }: Params) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const { id } = await params;
  try {
    const result = await prisma.$transaction((tx) => deleteLendBorrowWithPair(tx, session.userId, id));
    return result ? NextResponse.json({ success: true, pairedTransactionId: result.pairedTransactionId }) : notFound();
  } catch (e) {
    return handlePrismaError(e, "lend-borrow.delete");
  }
}
