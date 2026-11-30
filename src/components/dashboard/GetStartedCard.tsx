"use client";

import { useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { getStartedSteps, type GetStartedInput, type GetStartedStep } from "@/lib/get-started";
import { cn } from "@/utils";

interface GetStartedCardProps extends GetStartedInput {
  onDismiss: () => void;
  onLoadDemo: () => void;
}

function StepMark({ step, index }: { step: GetStartedStep; index: number }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
        step.done
          ? "bg-[var(--success)] text-white"
          : "border border-[var(--border)] text-[var(--muted-foreground)]"
      )}
    >
      {step.done ? "✓" : index + 1}
    </span>
  );
}

/** Accessible name that keeps the visible text and adds which step it belongs to. */
const actionLabel = (visible: string, step: GetStartedStep) => `${visible}: ${step.title}`;

const ACTION_CLASS =
  "inline-flex shrink-0 items-center justify-center rounded-lg bg-[var(--secondary)] px-3 py-1.5 text-sm font-medium text-[var(--secondary-foreground)] transition-all hover:opacity-80 focus:outline-none focus:ring-2 focus:ring-[var(--ring)] focus:ring-offset-2";

export function GetStartedCard({ transactionCount, budgetCount, onDismiss, onLoadDemo }: GetStartedCardProps) {
  const [addOpen, setAddOpen] = useState(false);
  const steps = getStartedSteps({ transactionCount, budgetCount });

  return (
    <>
      <Card id="get-started" className="hover:shadow-sm">
        <section aria-labelledby="get-started-title">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 id="get-started-title" className="text-lg font-semibold text-[var(--card-foreground)]">
                Get started with MoneyPilot
              </h2>
              <p className="mt-1 text-sm text-[var(--muted-foreground)]">
                Four quick ways to fill your dashboard.
              </p>
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss the get started card"
              className="rounded-lg p-1.5 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          <ol className="mt-4 divide-y divide-[var(--border)]">
            {steps.map((step, i) => (
              <li key={step.id} className="flex items-center gap-3 py-3">
                <StepMark step={step} index={i} />
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      "text-sm font-medium text-[var(--card-foreground)]",
                      step.done && "line-through opacity-70"
                    )}
                  >
                    {step.title}
                    {step.done && <span className="sr-only"> (done)</span>}
                  </p>
                  <p className="text-xs text-[var(--muted-foreground)]">{step.description}</p>
                </div>
                {step.id === "transaction" ? (
                  <Button size="sm" onClick={() => setAddOpen(true)} aria-label={actionLabel("Add", step)}>
                    Add
                  </Button>
                ) : step.id === "demo" ? (
                  <Button size="sm" variant="secondary" onClick={onLoadDemo} aria-label={actionLabel("Load demo data", step)}>
                    Load demo data
                  </Button>
                ) : (
                  <Link
                    href={step.href ?? "/"}
                    className={ACTION_CLASS}
                    aria-label={actionLabel(step.id === "budget" ? "Set budget" : "Import", step)}
                  >
                    {step.id === "budget" ? "Set budget" : "Import"}
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </section>
      </Card>

      <Drawer open={addOpen} onClose={() => setAddOpen(false)} title="Add Transaction">
        {addOpen && <TransactionForm onClose={() => setAddOpen(false)} />}
      </Drawer>
    </>
  );
}
