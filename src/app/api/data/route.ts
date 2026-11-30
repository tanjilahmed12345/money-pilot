import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { seedDefaultCategories } from "@/lib/seed-categories";
import { DEFAULT_CATEGORIES } from "@/lib/constants";
import { liabilityToClient } from "@/lib/liability-type";

// GET /api/data — fetch all data for the logged-in user
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;
  const userId = session.userId;

  try {
    const [
      transactions,
      loadedCategories,
      budgets,
      recurringTransactions,
      savingsGoals,
      assets,
      liabilities,
      netWorthSnapshots,
      merchantMappings,
      settings,
      aiSummary,
      lendBorrowTransactions,
    ] = await Promise.all([
      prisma.transaction.findMany({ where: { userId }, orderBy: { date: "desc" } }),
      prisma.category.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      prisma.budget.findMany({ where: { userId } }),
      prisma.recurringTransaction.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      prisma.savingsGoal.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      prisma.asset.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      prisma.liability.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
      prisma.netWorthSnapshot.findMany({ where: { userId }, orderBy: { month: "asc" } }),
      prisma.merchantMapping.findMany({ where: { userId } }),
      prisma.settings.findUnique({ where: { userId } }),
      prisma.aiSummary.findUnique({ where: { userId } }),
      prisma.lendBorrowTransaction.findMany({ where: { userId }, orderBy: { date: "desc" } }),
    ]);

    // Users who registered before default categories were seeded (or lost them to the old
    // reset bug) have none. Seed lazily; skipDuplicates makes concurrent loads safe.
    // By design, a user who deletes every category gets the defaults back on the next load.
    // A seed failure must not fail the whole data load: log it and return what was found.
    let categories = loadedCategories;
    if (categories.length === 0) {
      try {
        await seedDefaultCategories(prisma, userId);
        categories = await prisma.category.findMany({
          where: { userId },
          orderBy: { createdAt: "asc" },
        });
      } catch (seedError) {
        const e = seedError as { name?: string; code?: string };
        console.error("[GET /api/data] default category seed failed", { name: e?.name, code: e?.code });
      }
    }
    // Still none (seed failed, or the category migration has not run yet so the default ids
    // collide with another user's): show the defaults so the UI stays usable, as before T11.
    if (categories.length === 0) {
      categories = DEFAULT_CATEGORIES.map((c) => ({ ...c, userId })) as typeof categories;
    }

    const merchantMap: Record<string, string> = {};
    for (const m of merchantMappings) {
      merchantMap[m.merchant] = m.categoryId;
    }

    return NextResponse.json({
      transactions,
      categories,
      budgets,
      recurringTransactions,
      savingsGoals,
      assets,
      // Prisma returns `other_liability`; the client contract is "other".
      liabilities: liabilities.map(liabilityToClient),
      netWorthSnapshots,
      merchantMap,
      settings: settings ?? { theme: "system", currency: "৳" },
      aiSummary,
      lendBorrowTransactions,
    });
  } catch (error) {
    console.error("[GET /api/data]", error);
    return NextResponse.json(
      { error: "Failed to load data. Please try again." },
      { status: 500 }
    );
  }
}
