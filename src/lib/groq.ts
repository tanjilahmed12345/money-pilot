import { NextResponse } from "next/server";
import type { RateLimitResult } from "./rate-limit";

/**
 * Shared helpers for the routes that call Groq (categorize-merchant, spending-summary).
 *
 * Nothing here ever returns upstream error bodies or configuration state to the caller, and
 * nothing logs the API key or the upstream response body.
 */

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL = "llama-3.3-70b-versatile";

/** Abort the upstream call (including reading its body) after this long. */
export const GROQ_TIMEOUT_MS = 15_000;

/** Same message for "no key", "timeout", "upstream error" and "bad output": config state must not leak. */
export const AI_UNAVAILABLE_MESSAGE = "AI features are unavailable right now";

export type GroqFailure = "unconfigured" | "timeout" | "upstream" | "bad_response";

export type GroqResult = { ok: true; text: string } | { ok: false; reason: GroqFailure };

/**
 * Send one chat completion to Groq with a hard timeout.
 * `maxTokens` caps the model output. Failures are logged by reason / status only.
 */
export async function groqChat(
  messages: { role: "system" | "user"; content: string }[],
  maxTokens: number
): Promise<GroqResult> {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    console.error("[groq] not configured");
    return { ok: false, reason: "unconfigured" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
  try {
    const res = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model: GROQ_MODEL, messages, max_tokens: maxTokens }),
      signal: controller.signal,
    });

    if (!res.ok) {
      // Status only: the body can echo request content and is never forwarded.
      console.error("[groq] upstream error", { status: res.status });
      // Release the connection without reading the body.
      res.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "upstream" };
    }

    const data: unknown = await res.json();
    const content = (data as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]
      ?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      console.error("[groq] unexpected response shape");
      return { ok: false, reason: "bad_response" };
    }
    return { ok: true, text: content.trim() };
  } catch (err) {
    if (controller.signal.aborted) {
      console.error("[groq] timed out", { afterMs: GROQ_TIMEOUT_MS });
      return { ok: false, reason: "timeout" };
    }
    console.error("[groq] request failed", { name: err instanceof Error ? err.name : typeof err });
    return { ok: false, reason: "upstream" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether a failed Groq call should give the caller's quota unit back. Only failures the user
 * cannot cause: provider outage or error (`upstream`), `timeout`, and our own missing key
 * (`unconfigured`). NOT `bad_response`: empty or invalid model output can be steered by prompt
 * injection through the merchant or category text, so refunding it would let a user retry
 * crafted input for free.
 */
export function shouldRefundGroqFailure(reason: GroqFailure): boolean {
  return reason === "upstream" || reason === "timeout" || reason === "unconfigured";
}

/** 503 with the one generic message used for every Groq-side failure. */
export function aiUnavailable(): NextResponse {
  return NextResponse.json({ error: AI_UNAVAILABLE_MESSAGE }, { status: 503 });
}

// Control characters (C0, DEL, C1) become spaces so words stay apart.
const CONTROL_CHARS = /\p{Cc}/gu;
// Format characters (zero-width, bidi controls, BOM, soft hyphen, ...) and the Unicode tag block
// U+E0000-E007F (invisible "ASCII smuggling"; also category Cf) are dropped.
const INVISIBLE_CHARS = /[\p{Cf}\u{E0000}-\u{E007F}]/gu;

/**
 * Make a user-supplied string safe to embed in a prompt as DATA: NFKC-normalise first (so
 * look-alikes such as fullwidth ＜＞ become plain `<` `>` and are caught below), turn control
 * characters into spaces, drop invisible format / tag characters, remove `<` `>` so the string
 * cannot close or fake the delimiter tags the prompts use, and collapse whitespace. This does not make injection impossible; it keeps the
 * structure of the prompt intact. The impact of a successful injection is limited to the
 * caller's own output.
 */
// Note: dropping ZWJ / ZWNJ (both Cf) only changes how Bengali conjuncts render inside the prompt.
// That is cosmetic for the model and an acceptable price for closing the invisible-character gap.
export function cleanForPrompt(value: string, maxLength = 200): string {
  return value
    .normalize("NFKC")
    .replace(CONTROL_CHARS, " ")
    .replace(INVISIBLE_CHARS, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

/**
 * Response for a refused rate-limit check on a Groq route: 503 when the limiter itself was
 * unavailable (fail-closed), otherwise 429 with Retry-After.
 */
export function aiLimitResponse(limit: RateLimitResult): NextResponse {
  return limit.unavailable ? aiUnavailable() : aiRateLimited(limit.retryAfter);
}

/** 429 for the AI routes. Friendly message, whole-unit wait time, Retry-After in seconds. */
export function aiRateLimited(retryAfter: number): NextResponse {
  const seconds = Math.max(1, Math.ceil(retryAfter));
  const minutes = Math.ceil(seconds / 60);
  const wait = minutes >= 120 ? `${Math.ceil(minutes / 60)} hours` : minutes === 1 ? "1 minute" : `${minutes} minutes`;
  return NextResponse.json(
    { error: `AI request limit reached. Please try again in about ${wait}.` },
    { status: 429, headers: { "Retry-After": String(seconds) } }
  );
}
