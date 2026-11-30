"use client";

import { useMemo } from "react";
import { useStore } from "@/store";
import { formatCurrency, formatCurrencyShort, getMonthlyData, getMonthName } from "@/utils";
import { ChartFigure } from "./ChartFigure";
import { seriesTable, summarizeSeries } from "./chart-summary";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from "recharts";

export function SpendingTrendChart() {
  const transactions = useStore((s) => s.transactions);
  const currency = useStore((s) => s.settings.currency);

  const data = useMemo(
    () => getMonthlyData(transactions).map((d) => ({ ...d, name: getMonthName(d.month) })),
    [transactions]
  );

  if (data.length === 0) {
    return <div className="flex items-center justify-center h-[300px] text-[var(--muted-foreground)]">No data</div>;
  }

  const money = (n: number) => formatCurrency(n, currency);
  const series = [
    { key: "expense", label: "Expense" },
    { key: "income", label: "Income" },
  ];
  const points = data.map((d) => ({ label: d.name, values: { income: d.income, expense: d.expense } }));
  const title = "Monthly spending and income trend";

  return (
    <ChartFigure
      summary={summarizeSeries(title, points, series, money)}
      table={seriesTable(title, points, series, money)}
    >
    <ResponsiveContainer width="100%" height={350}>
      <LineChart data={data} margin={{ top: 5, right: 20, left: 10, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
        <XAxis dataKey="name" tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} />
        <YAxis tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} tickFormatter={(v) => formatCurrencyShort(Number(v), currency)} width={64} />
        <Tooltip
          formatter={(value) => [formatCurrency(Number(value), currency, { compact: true })]}
          contentStyle={{
            backgroundColor: "var(--card)",
            border: "1px solid var(--border)",
            borderRadius: "8px",
            color: "var(--card-foreground)",
          }}
        />
        <Legend />
        <Line type="monotone" dataKey="expense" stroke="var(--destructive)" name="Expense" strokeWidth={2} dot={{ r: 4 }} isAnimationActive={false} />
        <Line type="monotone" dataKey="income" stroke="var(--success)" name="Income" strokeWidth={2} dot={{ r: 4 }} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
    </ChartFigure>
  );
}
