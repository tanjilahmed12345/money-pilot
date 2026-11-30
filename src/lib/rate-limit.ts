import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "./prisma";

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the window resets (0 when ok). */
  retryAfter: number;
  /**
   * Only set with `failClosed`: the counter could not be read (database error), so the request
   * was refused for that reason and not because the caller used up its quota. Not a 429.
   */
  unavailable?: boolean;
}

export interface RateLimitOptions {
  /**
   * Refuse the request when the database errors, instead of letting it through. Use for routes
   * that cost money (Groq). A missing RateLimit table is still treated as fail-open, because
   * the owner may not have applied the migration yet.
   */
  failClosed?: boolean;
}

/** Probability that a call also prunes long-expired rows, to keep the table small. */
const CLEANUP_PROBABILITY = 0.01;

interface Row {
  count: number;
  retryAfter: number;
}

/**
 * Fixed-window rate limiter backed by Postgres (serverless memory is per instance).
 *
 * One atomic upsert increments the counter, or restarts the window when it has expired.
 * It uses $queryRaw with RETURNING (not $executeRaw) because the new count is needed and
 * $executeRaw only returns an affected-row number. The DB clock is used so instances
 * cannot disagree about time.
 *
 * Fails OPEN by default: if the RateLimit table is missing (P2021 / migration not run) or the DB
 * errors, the request is allowed and the problem is logged. Login keeps working either way.
 * With `{ failClosed: true }` a DB error refuses the request (`unavailable: true`), except when
 * the table is missing, which stays fail-open (and logged).
 */
export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
  options: RateLimitOptions = {}
): Promise<RateLimitResult> {
  try {
    const windowSecs = windowMs / 1000;
    const rows = await prisma.$queryRaw<Row[]>`
      INSERT INTO "RateLimit" ("key", "count", "resetAt")
      VALUES (
        ${key},
        1,
        (now() AT TIME ZONE 'UTC') + make_interval(secs => ${windowSecs}::double precision)
      )
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE
          WHEN "RateLimit"."resetAt" <= (now() AT TIME ZONE 'UTC') THEN 1
          ELSE "RateLimit"."count" + 1
        END,
        "resetAt" = CASE
          WHEN "RateLimit"."resetAt" <= (now() AT TIME ZONE 'UTC')
            THEN (now() AT TIME ZONE 'UTC') + make_interval(secs => ${windowSecs}::double precision)
          ELSE "RateLimit"."resetAt"
        END
      RETURNING
        "count"::int AS "count",
        GREATEST(EXTRACT(EPOCH FROM ("resetAt" - (now() AT TIME ZONE 'UTC'))), 0)::float8 AS "retryAfter"
    `;

    const row = rows[0];
    if (!row) throw new Error("rate limit upsert returned no row");

    if (Math.random() < CLEANUP_PROBABILITY) {
      try {
        await prisma.$executeRaw`
          DELETE FROM "RateLimit" WHERE "resetAt" < (now() AT TIME ZONE 'UTC') - interval '1 day'
        `;
      } catch {
        // Best-effort housekeeping; never affects the verdict.
      }
    }

    if (Number(row.count) > limit) {
      return { ok: false, retryAfter: Math.max(1, Math.ceil(Number(row.retryAfter))) };
    }
    return { ok: true, retryAfter: 0 };
  } catch (err) {
    // Log only the error name and code: Prisma messages can embed query parameters.
    const name = err instanceof Error ? err.name : typeof err;
    const code = errorCode(err);
    if (options.failClosed && !isMissingTable(err)) {
      console.error("[rate-limit] failing closed", { name, code });
      return { ok: false, retryAfter: 0, unavailable: true };
    }
    console.error("[rate-limit] failing open", { name, code });
    return { ok: true, retryAfter: 0 };
  }
}

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code: unknown }).code)
    : undefined;
}

/**
 * True when the error means the RateLimit table does not exist (migration not applied):
 * Prisma P2021, or a raw-query failure carrying Postgres 42P01 (undefined_table), including
 * the "relation ... does not exist" text.
 */
function isMissingTable(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as {
    code?: unknown;
    message?: unknown;
    meta?: { code?: unknown; message?: unknown };
    cause?: unknown;
  };
  if (e.code === "P2021" || e.code === "42P01" || e.meta?.code === "42P01") return true;
  const text = [e.message, e.meta?.message].filter((m): m is string => typeof m === "string").join(" ");
  if (/(?<!of )relation "[^"]*" does not exist/i.test(text)) return true;
  return e.cause !== undefined && e.cause !== err ? isMissingTable(e.cause) : false;
}

/**
 * Give back one unit of a counter (never below 0), e.g. when the AI provider failed and the
 * user got nothing for the call that was just counted. One atomic UPDATE; only touches a live
 * window. Fails open like rateLimit(): a missing table or DB error is logged and ignored.
 */
export async function refundRateLimit(key: string): Promise<void> {
  try {
    await prisma.$executeRaw`
      UPDATE "RateLimit"
      SET "count" = GREATEST("count" - 1, 0)
      WHERE "key" = ${key} AND "resetAt" > (now() AT TIME ZONE 'UTC')
    `;
  } catch (err) {
    console.error("[rate-limit] refund failed (ignored)", {
      name: err instanceof Error ? err.name : typeof err,
      code: errorCode(err),
    });
  }
}

/**
 * Delete a counter (e.g. after a successful login). Fails open like rateLimit(): a missing
 * table or DB error is logged and ignored.
 */
export async function resetRateLimit(key: string): Promise<void> {
  try {
    await prisma.$executeRaw`DELETE FROM "RateLimit" WHERE "key" = ${key}`;
  } catch (err) {
    console.error("[rate-limit] reset failed (ignored)", {
      name: err instanceof Error ? err.name : typeof err,
      code: errorCode(err),
    });
  }
}

/**
 * Client IP, preferring headers a client cannot forge. This assumes the app runs behind
 * Vercel's edge, which sets x-vercel-forwarded-for, x-real-ip and x-forwarded-for itself
 * (overwriting client values). Outside Vercel these headers are client-controlled, so the limit
 * could be evaded by spoofing them.
 */
export function getClientIp(req: Request): string {
  const vercel = req.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  if (vercel) return vercel;
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "unknown";
}

/** Hash identifiers (IP, email) so no personal data is stored in the RateLimit table. */
export function rateLimitKey(...parts: string[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

/** 429 response with Retry-After. Generic message; no detail about which limit tripped. */
export function tooManyRequests(retryAfter: number): NextResponse {
  const minutes = Math.max(1, Math.ceil(retryAfter / 60));
  return NextResponse.json(
    {
      error: `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    },
    { status: 429, headers: { "Retry-After": String(retryAfter) } }
  );
}
