import { seedDefaultCategories } from "@/lib/seed-categories";
import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { createToken, getTokenCookieOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { createUser, findUserByEmail, isUniqueViolation } from "@/lib/user-queries";
import { registerSchema } from "@/lib/validation";
import {
  getClientIp,
  rateLimit,
  rateLimitKey,
  tooManyRequests,
} from "@/lib/rate-limit";

const WINDOW_MS = 60 * 60 * 1000;
const PER_IP_LIMIT = 5;

const EXISTS = () =>
  NextResponse.json(
    { error: "An account with this email already exists" },
    { status: 409 }
  );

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
    // above bounds enumeration. Matches lower("email") exactly (not ILIKE, where `_` is a
    // wildcard), so it also catches legacy mixed-case rows.
    const existing = await findUserByEmail(body.email);
    if (existing) return EXISTS();

    const hashedPassword = await bcrypt.hash(body.password, 12);

    // Raw insert: a Prisma `create` always writes tokenVersion, which fails (P2022) until
    // migration 4 runs. createUser omits it, so the DB default (0) applies when the column
    // exists. User and default categories are created in one transaction: no account is left
    // without categories.
    const user = await prisma.$transaction(async (tx) => {
      const created = await createUser(
        {
          name: body.name,
          email: body.email,
          passwordHash: hashedPassword,
        },
        tx
      );
      await seedDefaultCategories(tx, created.id);
      return created;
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
    // Two simultaneous registrations of one email: the unique index rejects the second insert.
    if (isUniqueViolation(error)) return EXISTS();
    return handlePrismaError(error, "POST /api/auth/register");
  }
}
