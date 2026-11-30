import type { Prisma } from "@prisma/client";
import { DEFAULT_CATEGORIES } from "@/lib/constants";

/** Anything with a `category` delegate: the PrismaClient or an interactive-transaction client. */
type CategoryClient = { category: Pick<Prisma.TransactionClient["category"], "createMany"> };

/**
 * Insert the default categories for one user. Category ids are per user
 * (primary key is (userId, id)), so every user owns their own `cat-food` etc.
 *
 * REQUIRES migration 20261130140000_category_composite_pk. Without it the primary key is
 * still the global `id`, so for every user after the first the default ids collide: with
 * `skipDuplicates` (register, lazy seed) those users silently get no default categories,
 * and with strict mode (resets) the call throws P2002, which the routes return as 409 after
 * rolling back. Nothing is lost; /api/data shows the defaults until the migration runs.
 *
 * `skipDuplicates` (default true) makes the call idempotent and race-safe
 * (INSERT ... ON CONFLICT DO NOTHING), which register and the lazy seed in /api/data need.
 * Reset passes `false` so a collision aborts its transaction instead of silently leaving
 * the user with fewer categories.
 *
 * `createdAt` is staggered by 1 ms per default so `orderBy createdAt` returns them in the
 * DEFAULT_CATEGORIES order (a single createMany would stamp identical timestamps).
 */
export function seedDefaultCategories(
  tx: CategoryClient,
  userId: string,
  opts: { skipDuplicates?: boolean } = {}
) {
  const base = Date.now();
  return tx.category.createMany({
    data: DEFAULT_CATEGORIES.map((c, i) => ({
      ...c,
      userId,
      createdAt: new Date(base + i),
    })),
    skipDuplicates: opts.skipDuplicates ?? true,
  });
}
