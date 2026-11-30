/** Pure helpers for ConfirmDialog (kept DOM-free so they are unit-testable). */

/**
 * True when the typed text matches the required confirmation word. Exact and case-sensitive on
 * purpose ("RESET", not "reset"); only surrounding whitespace is forgiven.
 */
export function confirmTextMatches(typed: string, required: string | undefined): boolean {
  if (required === undefined || required === "") return true;
  return typed.trim() === required;
}
