"use client";

import { cn } from "@/utils";
import { FIELD_BASE, FieldLabel, FieldMessages, fieldBorder, useField } from "./field";

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: React.ReactNode;
  /** Error text. Sets aria-invalid and is announced; linked through aria-describedby. */
  error?: string;
  hint?: React.ReactNode;
  options: { value: string; label: string }[];
}

export function Select({
  label,
  error,
  hint,
  options,
  className,
  id,
  "aria-describedby": describedBy,
  ...props
}: SelectProps) {
  const field = useField({ id, error, hint, describedBy });
  return (
    <div className="flex flex-col gap-1.5">
      {label && <FieldLabel htmlFor={field.id}>{label}</FieldLabel>}
      <select
        {...field.controlProps}
        className={cn(FIELD_BASE, fieldBorder(!!error), className)}
        {...props}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      <FieldMessages hint={hint} hintId={field.hintId} error={error} errorId={field.errorId} />
    </div>
  );
}
