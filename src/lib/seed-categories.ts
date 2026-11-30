import type { Prisma } from "@prisma/client";
import { DEFAULT_CATEGORIES } from "@/lib/constants";

/** Anything with a `category` delegate: the PrismaClient or an interactive-transaction client. */
type CategoryClient = { category: Pick<Prisma.TransactionClient["category"], "createMany"> };

/**
 * Insert the default categories for one user. Category ids are per user
 * (primary key is (userId, id)), so every user owns their own `cat-food` etc.
 *
 * `skipDuplicates` (default true) makes the call idempotent and race-safe
 * (INSERT ... ON CONFLICT DO NOTHING), which register and the lazy seed in
 * /api/data need. It also keeps them working if the code is deployed before the
 * composite-key migration has run (the colliding ids are skipped instead of
 * throwing P2002). Reset passes `false` so a collision aborts its transaction
 * instead of silently leaving the user with fewer categories.
 */
export function seedDefaultCategories(
  tx: CategoryClient,
  userId: string,
  opts: { skipDuplicates?: boolean } = {}
) {
  return tx.category.createMany({
    data: DEFAULT_CATEGORIES.map((c) => ({ ...c, userId })),
    skipDuplicates: opts.skipDuplicates ?? true,
  });
}
