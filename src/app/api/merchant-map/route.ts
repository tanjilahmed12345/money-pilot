import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { merchantMapSetSchema, merchantMapDeleteSchema } from "@/lib/validation";

// GET /api/merchant-map
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  const mappings = await prisma.merchantMapping.findMany({
    where: { userId: session.userId },
  });
  const map: Record<string, string> = {};
  for (const m of mappings) {
    map[m.merchant] = m.categoryId;
  }
  return NextResponse.json(map);
}

// POST /api/merchant-map — upsert by user+merchant
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, merchantMapSetSchema);
  if (bad) return bad;

  const key = body.merchant.toLowerCase();
  const { categoryId } = body;
  try {
    const mapping = await prisma.merchantMapping.upsert({
      where: { userId_merchant: { userId: session.userId, merchant: key } },
      update: { categoryId },
      create: { userId: session.userId, merchant: key, categoryId },
    });
    return NextResponse.json(mapping, { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "merchant-map.set");
  }
}

// DELETE /api/merchant-map
export async function DELETE(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, merchantMapDeleteSchema);
  if (bad) return bad;

  const key = body.merchant.toLowerCase();
  try {
    await prisma.merchantMapping.delete({
      where: { userId_merchant: { userId: session.userId, merchant: key } },
    });
    return NextResponse.json({ success: true });
  } catch (e) {
    return handlePrismaError(e, "merchant-map.delete");
  }
}
