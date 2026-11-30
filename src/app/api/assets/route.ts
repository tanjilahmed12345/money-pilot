import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { assetCreateSchema } from "@/lib/validation";

// GET /api/assets
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  const assets = await prisma.asset.findMany({
    where: { userId: session.userId },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json(assets);
}

// POST /api/assets
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, assetCreateSchema);
  if (bad) return bad;

  try {
    const asset = await prisma.asset.create({
      data: { ...body, userId: session.userId },
    });
    return NextResponse.json(asset, { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "assets.create");
  }
}
