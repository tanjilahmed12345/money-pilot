import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError } from "@/lib/api-utils";
import { seedDefaultCategories } from "@/lib/seed-categories";

// POST /api/reset — reset all data for this user
export async function POST() {
  const [session, err] = await requireAuth();
  if (err) return err;
  const userId = session.userId;

  try {
    // One transaction, executed in order: either everything is wiped and re-seeded,
    // or nothing changes. Category ids are per user, so re-seeding never collides
    // with another user's rows.
    await prisma.$transaction([
      prisma.transaction.deleteMany({ where: { userId } }),
      prisma.budget.deleteMany({ where: { userId } }),
      prisma.recurringTransaction.deleteMany({ where: { userId } }),
      prisma.savingsGoal.deleteMany({ where: { userId } }),
      prisma.asset.deleteMany({ where: { userId } }),
      prisma.liability.deleteMany({ where: { userId } }),
      prisma.netWorthSnapshot.deleteMany({ where: { userId } }),
      prisma.merchantMapping.deleteMany({ where: { userId } }),
      prisma.aiSummary.deleteMany({ where: { userId } }),
      prisma.settings.deleteMany({ where: { userId } }),
      prisma.category.deleteMany({ where: { userId } }),
      prisma.lendBorrowTransaction.deleteMany({ where: { userId } }),
      // Re-seed default categories and settings for this user
      seedDefaultCategories(prisma, userId, { skipDuplicates: false }),
      prisma.settings.create({
        data: { userId, theme: "system", currency: "৳" },
      }),
    ]);

    return NextResponse.json({ success: true });
  } catch (e) {
    return handlePrismaError(e, "reset");
  }
}
