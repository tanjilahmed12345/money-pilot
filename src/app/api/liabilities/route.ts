import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { liabilityCreateSchema } from "@/lib/validation";
import { liabilityToClient } from "@/lib/liability-type";

// GET /api/liabilities
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  const liabilities = await prisma.liability.findMany({
    where: { userId: session.userId },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json(liabilities.map(liabilityToClient));
}

// POST /api/liabilities
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, liabilityCreateSchema);
  if (bad) return bad;

  try {
    const liability = await prisma.liability.create({
      data: { ...body, userId: session.userId },
    });
    return NextResponse.json(liabilityToClient(liability), { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "liabilities.create");
  }
}
