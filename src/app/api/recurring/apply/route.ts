import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { recurringApplySchema } from "@/lib/validation";
import { applyRecurring, isPlausibleClientDate } from "@/lib/recurring-apply";

/**
 * POST /api/recurring/apply  { today: "YYYY-MM-DD", forceId?: uuid, dueDate?: "YYYY-MM-DD" }
 *
 * Without forceId: for every non-paused recurring item due on or before `today` (the
 * client's local date; the server runs in UTC) create one transaction per missed
 * occurrence, dated on that occurrence, then move nextDueDate past today. At most 24
 * occurrences per item per call; items with more left are listed in `truncated`.
 *
 * With forceId: apply that item's next single occurrence now, dated today.
 *
 * Idempotent and race-safe (deterministic transaction ids plus an optimistic lock on
 * nextDueDate); see applyRecurring. Always scoped to the session user.
 *
 * An item whose occurrence id is already used by another user's row is skipped whole (not
 * claimed, nothing inserted); the rest still apply.
 *
 * 200 { transactions, recurring, applied, truncated, skipped }
 *   transactions: rows for the occurrences handled, recurring: the items as they are now,
 *   applied: how many transactions THIS call created, truncated: item ids with more due,
 *   skipped: item ids left untouched because of a squatted occurrence id.
 */
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, recurringApplySchema);
  if (bad) return bad;
  if (!isPlausibleClientDate(body.today)) {
    return NextResponse.json(
      { error: "Invalid request body", issues: [{ path: "today", message: "Must be today's date (within one day of the server date)" }] },
      { status: 400 }
    );
  }

  try {
    const result = await prisma.$transaction(
      (tx) => applyRecurring(tx, { userId: session.userId, ...body }),
      { maxWait: 10_000, timeout: 20_000 }
    );
    if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (e) {
    return handlePrismaError(e, "recurring.apply");
  }
}
