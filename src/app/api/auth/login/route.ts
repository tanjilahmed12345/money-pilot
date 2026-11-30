import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { findUserByEmail } from "@/lib/user-queries";
import { createToken, getTokenCookieOptions } from "@/lib/auth";
import { getTokenVersion } from "@/lib/auth-api";
import { handlePrismaError, parseJson } from "@/lib/api-utils";
import { loginSchema } from "@/lib/validation";
import {
  getClientIp,
  rateLimit,
  rateLimitKey,
  resetRateLimit,
  tooManyRequests,
} from "@/lib/rate-limit";

const WINDOW_MS = 15 * 60 * 1000;
const PER_IP_EMAIL_LIMIT = 5;
const PER_IP_LIMIT = 30;

// Cost-12 bcrypt hash of a random string nobody knows. Compared against when the email is
// unknown so both paths spend the same time (no user enumeration through timing).
const DUMMY_HASH = "$2b$12$uyTNscccfAUYwsIqh1NBKuWzBATlE3RYAgq74NMdFCGgY6zBzHw7K";

const INVALID = () =>
  NextResponse.json({ error: "Invalid email or password" }, { status: 401 });

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);

    // Per-IP cap first: cheap, and applies even to junk bodies.
    const ipLimit = await rateLimit(
      rateLimitKey("login:ip", ip),
      PER_IP_LIMIT,
      WINDOW_MS
    );
    if (!ipLimit.ok) return tooManyRequests(ipLimit.retryAfter);

    const [body, bad] = await parseJson(req, loginSchema);
    if (bad) return bad;

    const pairKey = rateLimitKey("login:ip-email", ip, body.email);
    const pairLimit = await rateLimit(
      pairKey,
      PER_IP_EMAIL_LIMIT,
      WINDOW_MS
    );
    if (!pairLimit.ok) return tooManyRequests(pairLimit.retryAfter);

    // Exact match on lower("email") so accounts stored with a mixed-case email (before
    // normalisation) still log in. Not ILIKE: `_` and `%` would act as wildcards.
    // Only id/name/email/password are selected; tokenVersion is read separately so login
    // survives a missing column.
    const user = await findUserByEmail(body.email);

    const valid = await bcrypt.compare(
      body.password,
      user ? user.password : DUMMY_HASH
    );
    if (!user || !valid) return INVALID();

    // A successful login must not use up the IP+email failure budget.
    await resetRateLimit(pairKey);

    const tv = (await getTokenVersion(user.id)) ?? 0;
    const token = await createToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      tv,
    });

    const response = NextResponse.json({
      user: { id: user.id, name: user.name, email: user.email },
    });

    response.cookies.set(getTokenCookieOptions(token));
    return response;
  } catch (error) {
    return handlePrismaError(error, "POST /api/auth/login");
  }
}
