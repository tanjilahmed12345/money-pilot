"use client";

import { cn } from "@/utils";
import { FIELD_BASE, FieldLabel, FieldMessages, fieldBorder, useField } from "./field";

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: React.ReactNode;
  /** Error text. Sets aria-invalid and is announced; linked through aria-describedby. */
  error?: string;
  hint?: React.ReactNode;
  /** Decoration inside the field, before the text (for example a currency symbol). */
  startAdornment?: React.ReactNode;
  /** Decoration inside the field, after the text (for example a spinner). */
  endAdornment?: React.ReactNode;
}

export function Input({
  label,
  error,
  hint,
  startAdornment,
  endAdornment,
  className,
  id,
  "aria-describedby": describedBy,
  ...props
}: InputProps) {
  const field = useField({ id, error, hint, describedBy });
  const input = (
    <input
      {...field.controlProps}
      className={cn(
        FIELD_BASE,
        fieldBorder(!!error),
        startAdornment ? "pl-8" : false,
        endAdornment ? "pr-9" : false,
        className
      )}
      {...props}
    />
  );
  return (
    <div className="flex flex-col gap-1.5">
      {label && <FieldLabel htmlFor={field.id}>{label}</FieldLabel>}
      {startAdornment || endAdornment ? (
        <div className="relative">
          {startAdornment && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[var(--muted-foreground)]"
            >
              {startAdornment}
            </span>
          )}
          {input}
          {endAdornment && (
            <span className="absolute right-2.5 top-1/2 -translate-y-1/2">{endAdornment}</span>
          )}
        </div>
      ) : (
        input
      )}
      <FieldMessages hint={hint} hintId={field.hintId} error={error} errorId={field.errorId} />
    </div>
  );
}
