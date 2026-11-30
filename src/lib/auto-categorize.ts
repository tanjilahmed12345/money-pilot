import { Category } from "@/types";

// Keyword → category ID mapping (shared with csv-import)
export const KEYWORD_MAP: Record<string, string> = {
  // Food
  grocery: "cat-food", restaurant: "cat-food", food: "cat-food", cafe: "cat-food",
  coffee: "cat-food", pizza: "cat-food", burger: "cat-food", lunch: "cat-food",
  dinner: "cat-food", breakfast: "cat-food", bakery: "cat-food", snack: "cat-food",
  // Transport
  uber: "cat-transport", lyft: "cat-transport", taxi: "cat-transport", gas: "cat-transport",
  fuel: "cat-transport", parking: "cat-transport", bus: "cat-transport", metro: "cat-transport",
  train: "cat-transport", flight: "cat-transport", airline: "cat-transport", toll: "cat-transport",
  pathao: "cat-transport", ride: "cat-transport",
  // Shopping
  amazon: "cat-shopping", shop: "cat-shopping", store: "cat-shopping", mall: "cat-shopping",
  market: "cat-shopping", clothing: "cat-shopping", fashion: "cat-shopping", purchase: "cat-shopping",
  daraz: "cat-shopping",
  // Salary
  salary: "cat-salary", payroll: "cat-salary", wages: "cat-salary", deposit: "cat-salary",
  freelance: "cat-salary", payment: "cat-salary",
  // Entertainment
  netflix: "cat-entertainment", spotify: "cat-entertainment", youtube: "cat-entertainment",
  movie: "cat-entertainment", cinema: "cat-entertainment", game: "cat-entertainment",
  music: "cat-entertainment", subscription: "cat-entertainment", hulu: "cat-entertainment",
  disney: "cat-entertainment", steam: "cat-entertainment",
  // Bills
  electric: "cat-bills", water: "cat-bills", internet: "cat-bills", phone: "cat-bills",
  utility: "cat-bills", bill: "cat-bills", rent: "cat-bills", insurance: "cat-bills",
  mortgage: "cat-bills", wifi: "cat-bills", mobile: "cat-bills",
  // Health
  pharmacy: "cat-health", hospital: "cat-health", doctor: "cat-health", medical: "cat-health",
  health: "cat-health", clinic: "cat-health", dentist: "cat-health", medicine: "cat-health",
  gym: "cat-health", fitness: "cat-health",
  // Education
  school: "cat-education", university: "cat-education", course: "cat-education",
  tuition: "cat-education", book: "cat-education", udemy: "cat-education",
  education: "cat-education", college: "cat-education", tutorial: "cat-education",
};

/**
 * Try to match a merchant name to a category using:
 * 1. User's merchant map (custom rules from corrections)
 * 2. Built-in keyword rules
 * Returns category ID or null if no match.
 */
export function matchCategory(
  merchant: string,
  merchantMap: Record<string, string>,
  categories: Category[]
): string | null {
  const lower = merchant.toLowerCase().trim();
  if (!lower) return null;

  // 1. Check user's merchant map (exact match on normalized name)
  if (merchantMap[lower]) {
    return merchantMap[lower];
  }

  // 2. Check keyword rules
  const catIds = new Set(categories.map((c) => c.id));
  for (const [keyword, catId] of Object.entries(KEYWORD_MAP)) {
    if (lower.includes(keyword) && catIds.has(catId)) {
      return catId;
    }
  }

  return null;
}

// ─── AI categorization (client side) ───────────────────────
// The server allows 60 calls per hour per user. Callers fall back to keyword rules or "others"
// whenever this returns null, so a limit or outage never breaks typing or importing.

/** Cooldown after a 429 when the server sends no usable Retry-After (ms). */
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
/** Never stay quiet for longer than the server's window. */
const MAX_COOLDOWN_MS = 60 * 60 * 1000;
/** Short pause after the AI route fails: unavailable (503 / any 5xx) or session expired (401). */
const UNAVAILABLE_COOLDOWN_MS = 60_000;
const CACHE_MAX = 200;

let blockedUntil = 0;
const cache = new Map<string, string | null>();

/** Test helper: forget cooldowns and cached answers. */
export function resetAiCategorizeState(): void {
  blockedUntil = 0;
  cache.clear();
}

/** True while the client is backing off after a 429 / 401 / 5xx and will not call the API. */
export function isAiCategorizeBlocked(): boolean {
  return Date.now() < blockedUntil;
}

function cooldownFromHeader(value: string | null): number {
  const secs = value === null ? NaN : Number(value);
  if (!Number.isFinite(secs) || secs <= 0) return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  return Math.min(secs * 1000, MAX_COOLDOWN_MS);
}

/**
 * Ask the server (which asks Groq) to categorize an unknown merchant.
 * Returns a category ID, or null when there is no answer for any reason: rate limit (429),
 * session expired (401), unavailable AI or other server error (5xx), network failure or an unrecognised merchant. Never throws.
 * After a 429, 401 or 5xx it stops calling the API until the cooldown ends. Definitive answers
 * (including "no match") are cached so retyping the same merchant costs no quota.
 */
export async function aiCategorize(
  merchant: string,
  categories: Category[]
): Promise<string | null> {
  if (isAiCategorizeBlocked()) return null;

  const cacheKey = `${merchant.trim().toLowerCase()}|${categories.map((c) => c.id).join(",")}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey) ?? null;

  try {
    const res = await fetch("/api/categorize-merchant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        merchant,
        categories: categories.map((c) => ({ id: c.id, name: c.name })),
      }),
    });
    if (res.status === 429) {
      blockedUntil = Date.now() + cooldownFromHeader(res.headers.get("Retry-After"));
      return null;
    }
    if (res.status === 401 || res.status >= 500) {
      // Not cached: the first attempt after the cooldown asks again.
      blockedUntil = Date.now() + UNAVAILABLE_COOLDOWN_MS;
      return null;
    }
    if (!res.ok) return null;

    const data = await res.json();
    const id = typeof data?.categoryId === "string" && data.categoryId ? data.categoryId : null;
    // Only trust ids the user actually has.
    const result = id !== null && categories.some((c) => c.id === id) ? id : null;
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(cacheKey, result);
    return result;
  } catch {
    return null;
  }
}
