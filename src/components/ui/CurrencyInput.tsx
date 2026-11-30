"use client";

import { useState } from "react";
import { useStore } from "@/store";
import { AMOUNT_INPUT_PATTERN, nextAmountText, parseAmount, validateAmount } from "@/utils";
import type { AmountEditKind } from "@/utils";
import { Input } from "./Input";

interface CurrencyInputProps
  extends Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    "type" | "value" | "onChange" | "inputMode" | "pattern" | "min" | "max" | "step"
  > {
  label?: string;
  /** Error from the form (for example "Amount is required" on submit). Wins over the live one. */
  error?: string;
  hint?: React.ReactNode;
  /** The raw text, kept as a string so "12." and "0.0" survive while typing. */
  value: string;
  /** Called with the sanitised text and its parsed number (null while empty or invalid). */
  onChange: (value: string, parsed: number | null) => void;
}

/**
 * Money field: the Settings currency symbol as a prefix, a decimal keypad, and no
 * `type="number"` (it misbehaves on some Android keyboards). Keystrokes that cannot be part
 * of an amount are ignored. Pasted text is cleaned (Bengali digits, a leading ৳/Tk/BDT/$/€,
 * grouping commas); a paste that is still unusable stays in the field and shows its validation
 * message at once instead of vanishing. After the user leaves the field, an invalid value
 * shows its message (finite, above zero, at most 1e12 and two decimals).
 */
export function CurrencyInput({
  label,
  error,
  value,
  onChange,
  onBlur,
  ...props
}: CurrencyInputProps) {
  const currency = useStore((s) => s.settings.currency);
  const [touched, setTouched] = useState(false);

  const live = touched && value.trim() !== "" ? validateAmount(value) : null;
  const liveError = live && !live.ok ? live.error : undefined;

  return (
    <Input
      {...props}
      label={
        label && (
          <>
            {label}
            <span className="sr-only"> in {currency}</span>
          </>
        )
      }
      type="text"
      inputMode="decimal"
      pattern={AMOUNT_INPUT_PATTERN}
      autoComplete="off"
      placeholder={props.placeholder ?? "0.00"}
      startAdornment={currency}
      value={value}
      error={error ?? liveError}
      onChange={(e) => {
        const inputType = (e.nativeEvent as InputEvent).inputType ?? "";
        const kind: AmountEditKind = inputType.startsWith("insertFromPaste") || inputType === "insertFromDrop"
          ? "paste"
          : inputType.startsWith("delete")
            ? "delete"
            : "type";
        const next = nextAmountText(value, e.target.value, kind);
        if (next === null) return;
        if (kind === "paste") setTouched(true);
        onChange(next, parseAmount(next));
      }}
      onBlur={(e) => {
        setTouched(true);
        onBlur?.(e);
      }}
    />
  );
}
