import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { lendBorrowCreateSchema } from "@/lib/validation";
import { createLendBorrowWithPair } from "@/lib/lend-borrow-server";

// GET /api/lend-borrow
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  const items = await prisma.lendBorrowTransaction.findMany({
    where: { userId: session.userId },
    orderBy: { date: "desc" },
  });
  return NextResponse.json(items);
}

// POST /api/lend-borrow
// Creates the entry AND its paired Transaction (deterministic id, see lend-borrow-pair.ts) in one
// database transaction. The optional `category` is the paired transaction's category.
// A repeated id answers 409 (the entry or its paired id exists) and writes nothing.
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, lendBorrowCreateSchema);
  if (bad) return bad;

  try {
    const item = await prisma.$transaction((tx) => createLendBorrowWithPair(tx, session.userId, body));
    return NextResponse.json(item, { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "lend-borrow.create");
  }
}
