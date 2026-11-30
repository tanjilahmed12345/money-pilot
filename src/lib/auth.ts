import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  throw new Error("JWT_SECRET environment variable is not set");
}
// A short secret weakens HS256. We warn instead of throwing so a weak production secret
// cannot take the site down; the owner should rotate it to 32+ characters.
// Never log the secret or its length.
const MIN_SECRET_LENGTH = 32;
if (jwtSecret.length < MIN_SECRET_LENGTH) {
  console.warn(
    "[auth] JWT_SECRET is shorter than the recommended minimum of 32 characters. Rotate it to a longer random value."
  );
}
const secret = new TextEncoder().encode(jwtSecret);

const TOKEN_NAME = "mp-auth-token";
const EXPIRY = "7d";

export interface JWTPayload {
  userId: string;
  email: string;
  name: string;
  /** Session version; must equal User.tokenVersion. Tokens issued before T12 have none (= 0). */
  tv?: number;
}

export async function createToken(payload: JWTPayload): Promise<string> {
  return new SignJWT(payload as unknown as Record<string, unknown>)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(EXPIRY)
    .sign(secret);
}

export async function verifyToken(token: string): Promise<JWTPayload | null> {
  try {
    // Pin the algorithm so a token cannot pick its own (e.g. "none" or another HMAC size).
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256"],
      requiredClaims: ["exp"],
    });
    if (typeof payload.userId !== "string" || !payload.userId) return null;
    return payload as unknown as JWTPayload;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<JWTPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(TOKEN_NAME)?.value;
  if (!token) return null;
  return verifyToken(token);
}

export function getTokenCookieOptions(token: string) {
  return {
    name: TOKEN_NAME,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: 60 * 60 * 24 * 7, // 7 days
  };
}

export function getLogoutCookieOptions() {
  return {
    name: TOKEN_NAME,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: 0,
  };
}
