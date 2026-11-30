"use client";

import { useId, useState } from "react";
import type { ChartTable } from "./chart-summary";

interface ChartFigureProps {
  /** Text alternative for the chart (see chart-summary.ts). */
  summary: string;
  /** When given, shows a "View as table" toggle that swaps the chart for an accessible table. */
  table?: ChartTable;
  children: React.ReactNode;
  className?: string;
}

/**
 * Wraps a Recharts chart so it has a text alternative: the chart is exposed as one image with a
 * summary label, and (optionally) the same data can be shown as a real <table>.
 */
export function ChartFigure({ summary, table, children, className }: ChartFigureProps) {
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();

  return (
    <div className={className}>
      {table && (
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={() => setShowTable((v) => !v)}
            aria-pressed={showTable}
            aria-controls={tableId}
            className="min-h-10 rounded-lg px-3 text-xs font-medium text-[var(--primary)] hover:bg-[var(--accent)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
          >
            Show data table
          </button>
        </div>
      )}
      {table && showTable ? (
        <div
          id={tableId}
          role="region"
          aria-label={table.caption}
          tabIndex={0}
          className="max-h-[420px] overflow-auto rounded-lg border border-[var(--border)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
        >
          <table className="w-full text-sm">
            <caption className="px-3 py-2 text-left text-xs text-[var(--muted-foreground)]">{table.caption}</caption>
            <thead className="sticky top-0 bg-[var(--muted)]">
              <tr>
                {table.headers.map((h, i) => (
                  <th
                    key={h + i}
                    scope="col"
                    className={`px-3 py-2 text-xs font-semibold text-[var(--muted-foreground)] ${i === 0 ? "text-left" : "text-right"}`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, r) => (
                <tr key={r} className="border-t border-[var(--border)]">
                  {row.map((cell, c) =>
                    c === 0 ? (
                      <th key={c} scope="row" className="px-3 py-2 text-left font-medium text-[var(--card-foreground)]">
                        {cell}
                      </th>
                    ) : (
                      <td key={c} className="px-3 py-2 text-right tabular-nums text-[var(--card-foreground)]">
                        {cell}
                      </td>
                    )
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div id={table ? tableId : undefined} role="img" aria-label={summary}>
          {children}
        </div>
      )}
    </div>
  );
}
