"use client";

import { useId } from "react";

/**
 * Shared wiring for Input, CurrencyInput and Select: a stable id (the caller's, or one from
 * useId), plus the ids and ARIA attributes that tie the hint and error text to the control.
 */
export function useField({
  id,
  error,
  hint,
  describedBy,
}: {
  id?: string;
  error?: string;
  hint?: React.ReactNode;
  describedBy?: string;
}) {
  const generated = useId();
  const fieldId = id ?? generated;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const ids = [describedBy, hintId, errorId].filter(Boolean).join(" ");
  return {
    id: fieldId,
    hintId,
    errorId,
    controlProps: {
      id: fieldId,
      "aria-invalid": error ? (true as const) : undefined,
      "aria-describedby": ids || undefined,
    },
  };
}

export function FieldLabel({ htmlFor, children }: { htmlFor: string; children: React.ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="text-sm font-medium text-[var(--foreground)]">
      {children}
    </label>
  );
}

export function FieldMessages({
  hint,
  hintId,
  error,
  errorId,
}: {
  hint?: React.ReactNode;
  hintId?: string;
  error?: string;
  errorId?: string;
}) {
  return (
    <>
      {hint && (
        <p id={hintId} className="text-[11px] text-[var(--muted-foreground)]">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-xs text-[var(--destructive)]">
          {error}
        </p>
      )}
    </>
  );
}

export const FIELD_BASE =
  "w-full rounded-lg border bg-[var(--background)] px-3 py-2 text-sm text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-2 transition-colors";

export function fieldBorder(invalid: boolean): string {
  return invalid
    ? "border-[var(--destructive)] focus:border-[var(--destructive)] focus:ring-[var(--destructive)]/20"
    : "border-[var(--input)] focus:border-[var(--ring)] focus:ring-[var(--ring)]/20";
}
