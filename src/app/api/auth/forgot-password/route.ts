import { NextResponse } from "next/server";

// T13: password reset is disabled until an email provider exists. Nothing is read, stored,
// logged or returned here (the old route logged the reset token and returned it outside production).
export async function POST() {
  return NextResponse.json(
    { error: "Password reset is not available." },
    { status: 410 }
  );
}
