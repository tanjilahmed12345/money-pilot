import { NextResponse } from "next/server";
import { getVerifiedSession } from "@/lib/auth-api";

export async function GET() {
  const session = await getVerifiedSession();

  if (!session) {
    return NextResponse.json({ user: null }, { status: 401 });
  }

  return NextResponse.json({
    user: {
      id: session.userId,
      email: session.email,
      name: session.name,
    },
  });
}
