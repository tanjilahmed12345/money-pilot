import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError } from "@/lib/api-utils";
import { seedDefaultCategories } from "@/lib/seed-categories";

// POST /api/categories/reset — reset to default categories for this user
export async function POST() {
  const [session, err] = await requireAuth();
  if (err) return err;
  const userId = session.userId;

  try {
    // One transaction: if the re-seed fails, the user keeps their existing categories.
    const [, , categories] = await prisma.$transaction([
      prisma.category.deleteMany({ where: { userId } }),
      seedDefaultCategories(prisma, userId, { skipDuplicates: false }),
      prisma.category.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    ]);
    return NextResponse.json(categories);
  } catch (e) {
    return handlePrismaError(e, "categories.reset");
  }
}
