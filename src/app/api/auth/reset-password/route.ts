import { NextResponse } from "next/server";

// T13: password reset is disabled until an email provider exists. Existing PasswordResetToken
// rows are ignored and can no longer be redeemed (the old route accepted any unexpired token).
export async function POST() {
  return NextResponse.json(
    { error: "Password reset is not available." },
    { status: 410 }
  );
}
