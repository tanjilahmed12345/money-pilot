"use client";

import { useMemo } from "react";
import { useShallowStore } from "@/hooks/useShallowStore";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatCurrency, formatCurrencyShort, getMonthlyData, parseLocalDate } from "@/utils";
import { ChartFigure } from "@/components/charts/ChartFigure";
import { seriesTable, summarizeSeries } from "@/components/charts/chart-summary";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";

const MONTHS_TO_SHOW = 6;

export function CashFlowTrend() {
  const { transactions, currency } = useShallowStore((s) => ({
    transactions: s.transactions,
    currency: s.settings.currency,
  }));

  const chartData = useMemo(() => {
    const all = getMonthlyData(transactions);
    const recent = all.slice(-MONTHS_TO_SHOW);
    return recent.map((d) => ({
      ...d,
      label: parseLocalDate(d.month + "-01").toLocaleDateString("en", {
        month: "short",
        year: "2-digit",
      }),
      net: d.income - d.expense,
    }));
  }, [transactions]);

  if (chartData.length === 0) {
    return (
      <Card>
        <h2 className="text-base sm:text-lg font-semibold text-[var(--card-foreground)] mb-4">
          Cash Flow Trend
        </h2>
        <EmptyState
          icon="📊"
          title="No data yet"
          description="Income & expense trends will appear here"
        />
      </Card>
    );
  }

  const flowTitle = `Income and expenses, last ${chartData.length} months`;
  const flowSeries = [
    { key: "income", label: "Income" },
    { key: "expense", label: "Expense" },
  ];
  const flowPoints = chartData.map((d) => ({ label: d.label, values: { income: d.income, expense: d.expense } }));

  return (
    <Card>
      <h2 className="text-base sm:text-lg font-semibold text-[var(--card-foreground)] mb-1">
        Cash Flow Trend
      </h2>
      <p className="text-xs text-[var(--muted-foreground)] mb-4">
        Last {chartData.length} months — income vs expenses
      </p>

      <ChartFigure
        summary={summarizeSeries(flowTitle, flowPoints, flowSeries, (n) => formatCurrency(n, currency))}
        table={seriesTable(flowTitle, flowPoints, flowSeries, (n) => formatCurrency(n, currency))}
      >
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={chartData} barGap={4} barCategoryGap="20%">
          <CartesianGrid
            strokeDasharray="3 3"
            stroke="var(--border)"
            vertical={false}
          />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => formatCurrencyShort(Number(v), currency)}
            width={56}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: "var(--card)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
              color: "var(--card-foreground)",
              fontSize: "13px",
            }}
            formatter={(value, name) => [
              formatCurrency(Number(value), currency, { compact: true }),
              name === "income" ? "Income" : "Expenses",
            ]}
            labelFormatter={(label) => label}
          />
          <Bar dataKey="income" fill="var(--success)" radius={[4, 4, 0, 0]} />
          <Bar dataKey="expense" fill="var(--destructive)" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
      </ChartFigure>

      {/* Mini legend */}
      <div className="flex items-center justify-center gap-5 mt-3">
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[var(--success)]" />
          <span className="text-xs text-[var(--muted-foreground)]">Income</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-[var(--destructive)]" />
          <span className="text-xs text-[var(--muted-foreground)]">Expenses</span>
        </div>
      </div>

      {/* Net summary for latest month */}
      {chartData.length > 0 && (() => {
        const latest = chartData[chartData.length - 1];
        const isPositive = latest.net >= 0;
        return (
          <div className="mt-4 pt-3 border-t border-[var(--border)] flex items-center justify-between">
            <span className="text-xs text-[var(--muted-foreground)]">
              Net this month
            </span>
            <span
              className="text-sm font-bold"
              style={{ color: isPositive ? "var(--success-text)" : "var(--danger-text)" }}
            >
              {isPositive ? "+" : "-"}{formatCurrency(Math.abs(latest.net), currency, { compact: true })}
            </span>
          </div>
        );
      })()}
    </Card>
  );
}
