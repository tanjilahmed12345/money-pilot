import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { createToken, getTokenCookieOptions } from "@/lib/auth";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { registerSchema } from "@/lib/validation";
import {
  getClientIp,
  rateLimit,
  rateLimitKey,
  tooManyRequests,
} from "@/lib/rate-limit";

const WINDOW_MS = 60 * 60 * 1000;
const PER_IP_LIMIT = 5;

export async function POST(req: NextRequest) {
  try {
    const limit = await rateLimit(
      rateLimitKey("register:ip", getClientIp(req)),
      PER_IP_LIMIT,
      WINDOW_MS
    );
    if (!limit.ok) return tooManyRequests(limit.retryAfter);

    const [body, bad] = await parseJson(req, registerSchema);
    if (bad) return bad;

    // Owner decision (T12): keep the 409 for an existing email. It reveals that an address is
    // registered, but a clear message matters more for this app and the per-IP rate limit
    // above bounds enumeration. Case-insensitive so it also catches legacy mixed-case rows.
    const existing = await prisma.user.findFirst({
      where: { email: { equals: body.email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) {
      return NextResponse.json(
        { error: "An account with this email already exists" },
        { status: 409 }
      );
    }

    const hashedPassword = await bcrypt.hash(body.password, 12);

    // Explicit select: a new user's tokenVersion is the column default (0), and not selecting
    // it lets registration work before the T12 migration has run.
    const user = await prisma.user.create({
      data: { name: body.name, email: body.email, password: hashedPassword },
      select: { id: true, name: true, email: true },
    });

    const token = await createToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      tv: 0,
    });

    const response = NextResponse.json(
      { user: { id: user.id, name: user.name, email: user.email } },
      { status: 201 }
    );

    response.cookies.set(getTokenCookieOptions(token));
    return response;
  } catch (error) {
    // P2002 (two simultaneous registrations of one email) maps to 409 here.
    return handlePrismaError(error, "POST /api/auth/register");
  }
}
