import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";

// Explicit allowlist of public static-file extensions. (A bare `includes(".")` let any path
// containing a dot, e.g. /api/transactions/x.json, skip authentication.)
const STATIC_FILE = /\.(svg|png|jpg|jpeg|gif|webp|ico|txt|xml|webmanifest|css|js|map|woff2?)$/i;

const unauthorized = () =>
  NextResponse.json({ error: "Unauthorized" }, { status: 401 });

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");

  // Public paths. Static files are only exempt outside /api: API routes always need a session.
  if (
    pathname === "/auth" ||
    pathname.startsWith("/api/auth/") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon") ||
    (!isApi && STATIC_FILE.test(pathname))
  ) {
    return NextResponse.next();
  }

  const token = req.cookies.get("mp-auth-token")?.value;

  // The edge runtime only verifies the signature. The tokenVersion (revocation) check needs the
  // database, so it happens in requireAuth() inside each API route.
  const session = token ? await verifyToken(token) : null;

  if (!session) {
    const response = isApi
      ? unauthorized()
      : NextResponse.redirect(new URL("/auth", req.url));
    if (token) response.cookies.delete("mp-auth-token");
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
