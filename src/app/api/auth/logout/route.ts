import { NextResponse } from "next/server";
import { getLogoutCookieOptions } from "@/lib/auth";
import { getVerifiedSession, revokeSessions } from "@/lib/auth-api";

// Logs out everywhere: bumping tokenVersion invalidates every JWT issued for this user.
export async function POST() {
  let revokeFailed = false;
  try {
    const session = await getVerifiedSession();
    if (session) await revokeSessions(session.userId);
  } catch (error) {
    revokeFailed = true;
    console.error("[auth] logout could not revoke sessions", {
      name: error instanceof Error ? error.name : typeof error,
    });
  }

  // The cookie is always cleared, even if revocation failed.
  const response = revokeFailed
    ? NextResponse.json(
        { error: "Logged out on this device, but other sessions could not be revoked" },
        { status: 500 }
      )
    : NextResponse.json({ message: "Logged out" });
  response.cookies.set(getLogoutCookieOptions());
  return response;
}
