import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAuth } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { settingsUpdateSchema } from "@/lib/validation";

// GET /api/settings
export async function GET() {
  const [session, err] = await requireAuth();
  if (err) return err;

  let settings = await prisma.settings.findUnique({
    where: { userId: session.userId },
  });
  if (!settings) {
    settings = await prisma.settings.create({
      data: { userId: session.userId, theme: "system", currency: "৳" },
    });
  }
  return NextResponse.json(settings);
}

// PATCH /api/settings
export async function PATCH(req: NextRequest) {
  const [session, err] = await requireAuth();
  if (err) return err;

  const [body, bad] = await parseJson(req, settingsUpdateSchema);
  if (bad) return bad;

  // Whitelist: userId always comes from the session and is never taken from the body.
  const fields = { theme: body.theme, currency: body.currency };
  try {
    const settings = await prisma.settings.upsert({
      where: { userId: session.userId },
      update: fields,
      create: { userId: session.userId, ...fields },
    });
    return NextResponse.json(settings);
  } catch (e) {
    return handlePrismaError(e, "settings.update");
  }
}
