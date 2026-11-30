import { NextResponse } from "next/server";
import { getSession, JWTPayload } from "./auth";
import { prisma } from "./prisma";

function prismaCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code: unknown }).code)
    : undefined;
}

/** True when the User.tokenVersion column does not exist yet (migration not run). */
export function isMissingColumn(err: unknown): boolean {
  return prismaCode(err) === "P2022";
}

/**
 * Current session version for a user.
 * Returns null when the user no longer exists. Falls back to 0 when the tokenVersion
 * column is missing (T12 migration not applied yet), so auth keeps working before it runs.
 * Any other DB error propagates: auth fails closed.
 */
export async function getTokenVersion(userId: string): Promise<number | null> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { tokenVersion: true },
    });
    return user ? user.tokenVersion : null;
  } catch (err) {
    if (isMissingColumn(err)) {
      console.warn("[auth] User.tokenVersion column missing; run migrations. Treating as 0.");
      // Still reject tokens for users that no longer exist.
      const exists = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
      return exists ? 0 : null;
    }
    throw err;
  }
}

/**
 * Invalidate every session of a user ("log out everywhere") by bumping tokenVersion.
 * A missing column (migration not run) is tolerated: nothing to bump, returns false.
 */
export async function revokeSessions(userId: string): Promise<boolean> {
  try {
    await prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
      select: { id: true },
    });
    return true;
  } catch (err) {
    if (isMissingColumn(err)) {
      console.warn("[auth] User.tokenVersion column missing; sessions not revoked.");
      return false;
    }
    throw err;
  }
}

/**
 * The cookie's session if its signature is valid AND its `tv` matches the DB tokenVersion.
 * (The edge middleware can only check the signature; this is the authoritative check.)
 */
export async function getVerifiedSession(): Promise<JWTPayload | null> {
  const session = await getSession();
  if (!session) return null;
  const current = await getTokenVersion(session.userId);
  if (current === null) return null;
  const tv = typeof session.tv === "number" ? session.tv : 0;
  return tv === current ? session : null;
}

/**
 * Get the authenticated user's session or return a 401 response.
 * Usage in API routes:
 *   const [session, errorRes] = await requireAuth();
 *   if (errorRes) return errorRes;
 *   // session.userId is now available
 */
export async function requireAuth(): Promise<
  [JWTPayload, null] | [null, NextResponse]
> {
  const session = await getVerifiedSession();
  if (!session) {
    return [
      null,
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    ];
  }
  return [session, null];
}
