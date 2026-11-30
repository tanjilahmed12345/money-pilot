"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useShallowStore } from "@/hooks/useShallowStore";
import { Card } from "@/components/ui/Card";
import { dueLabel, selectDueRecurring, selectUnsettledBalances } from "@/lib/due-this-week";
import { formatCurrency, formatDateShort, todayLocal } from "@/utils";

const MAX_BALANCES = 5;

/**
 * Reminders: recurring items due in the next 7 days (or overdue) and unsettled lend/borrow
 * balances per person. Renders nothing when both are empty.
 */
export function DueThisWeek() {
  const { recurring, lendBorrow, currency } = useShallowStore((s) => ({
    recurring: s.recurringTransactions,
    lendBorrow: s.lendBorrowTransactions,
    currency: s.settings.currency,
  }));

  const due = useMemo(() => selectDueRecurring(recurring, todayLocal()), [recurring]);
  const balances = useMemo(() => selectUnsettledBalances(lendBorrow), [lendBorrow]);

  if (due.length === 0 && balances.length === 0) return null;

  const shownBalances = balances.slice(0, MAX_BALANCES);
  const hiddenBalances = balances.length - shownBalances.length;

  return (
    <Card>
      <section aria-labelledby="due-this-week-heading" className="space-y-5">
        <h2 id="due-this-week-heading" className="text-lg font-semibold text-[var(--card-foreground)]">
          Due this week
        </h2>

        {due.length > 0 && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-medium text-[var(--muted-foreground)]">Recurring payments</h3>
              <Link href="/recurring" className="text-sm text-[var(--primary)] hover:underline">
                View recurring
              </Link>
            </div>
            <ul className="space-y-2">
              {due.map((r) => (
                <li
                  key={r.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-[var(--card-foreground)]">{r.title}</p>
                    <p
                      className={`text-xs ${
                        r.overdue || r.daysUntil === 0
                          ? "font-medium text-[var(--danger-text)]"
                          : "text-[var(--muted-foreground)]"
                      }`}
                    >
                      {dueLabel(r.daysUntil)} · {formatDateShort(r.dueDate)}
                    </p>
                  </div>
                  <span
                    className="shrink-0 text-sm font-semibold"
                    style={{
                      color:
                        r.type === "transfer"
                          ? "var(--primary)"
                          : r.type === "income"
                            ? "var(--success-text)"
                            : "var(--danger-text)",
                    }}
                  >
                    <span className="sr-only">{r.type === "income" ? "Income " : r.type === "expense" ? "Expense " : "Transfer "}</span>
                    {formatCurrency(r.amount, currency, { compact: true })}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {balances.length > 0 && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-medium text-[var(--muted-foreground)]">Unsettled lend &amp; borrow</h3>
              <Link href="/lend-borrow" className="text-sm text-[var(--primary)] hover:underline">
                View lend &amp; borrow
              </Link>
            </div>
            <ul className="space-y-2">
              {shownBalances.map((p) => (
                <li
                  key={p.name.toLowerCase().trim()}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] px-4 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-[var(--card-foreground)]">{p.name}</p>
                    <p className="text-xs text-[var(--muted-foreground)]">{p.net > 0 ? "will pay you" : "you owe"}</p>
                  </div>
                  <span
                    className="shrink-0 text-sm font-semibold"
                    style={{ color: p.net > 0 ? "var(--success-text)" : "var(--danger-text)" }}
                  >
                    {formatCurrency(Math.abs(p.net), currency, { compact: true })}
                  </span>
                </li>
              ))}
            </ul>
            {hiddenBalances > 0 && (
              <p className="mt-2 text-xs text-[var(--muted-foreground)]">
                and {hiddenBalances} more {hiddenBalances === 1 ? "person" : "people"}
              </p>
            )}
          </div>
        )}
      </section>
    </Card>
  );
}
