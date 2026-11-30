import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, MAX_IMPORT_BODY_BYTES, parseJson } from "@/lib/api-utils";
import { transactionImportSchema } from "@/lib/validation";

// POST /api/transactions/import — bulk import (max 5000 rows, 5 MB)
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [rows, bad] = await parseJson(req, transactionImportSchema, {
    maxBytes: MAX_IMPORT_BODY_BYTES,
  });
  if (bad) return bad;

  try {
    const created = await prisma.transaction.createMany({
      data: rows.map((t) => ({
        id: t.id,
        title: t.title,
        amount: t.amount,
        type: t.type,
        category: t.category,
        date: t.date,
        notes: t.notes,
        userId: session.userId,
      })),
      skipDuplicates: true,
    });
    return NextResponse.json({ count: created.count }, { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "transactions.import");
  }
}
