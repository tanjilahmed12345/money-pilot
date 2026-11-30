import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { aiRateLimited } from "@/lib/groq";
import { rateLimit, rateLimitKey } from "@/lib/rate-limit";
import { aiSummarySaveSchema } from "@/lib/validation";

// GET /api/ai-summary
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  const summary = await prisma.aiSummary.findUnique({
    where: { userId: session.userId },
  });
  return NextResponse.json(summary);
}

// POST /api/ai-summary
export async function POST(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, aiSummarySaveSchema);
  if (bad) return bad;

  // This route only stores text (it never calls Groq). The limit stops a client from hammering
  // the table; a user generates at most 10 summaries a day, so 30 saves an hour is generous.
  // Deliberately fail-open (no failClosed): saving costs no Groq call, so a limiter outage must
  // not stop users from saving their own summary.
  const limit = await rateLimit(rateLimitKey("ai-summary-save", session.userId), 30, 60 * 60 * 1000);
  if (!limit.ok) return aiRateLimited(limit.retryAfter);

  const { text, generatedAt, transactionCount } = body;
  try {
    const summary = await prisma.aiSummary.upsert({
      where: { userId: session.userId },
      update: { text, generatedAt, transactionCount },
      create: { userId: session.userId, text, generatedAt, transactionCount },
    });
    return NextResponse.json(summary, { status: 201 });
  } catch (e) {
    return handlePrismaError(e, "ai-summary.save");
  }
}

// DELETE /api/ai-summary
export async function DELETE() {
  const [session, err] = await requireAuth();
  if (err) return err;

  await prisma.aiSummary.deleteMany({ where: { userId: session.userId } });
  return NextResponse.json({ success: true });
}
