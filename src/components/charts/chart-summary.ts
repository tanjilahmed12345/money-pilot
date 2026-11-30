/**
 * Pure helpers that turn chart data into text: a short summary for the chart's accessible name
 * (role="img" + aria-label) and the rows of the "View as table" alternative.
 */

export type MoneyFormat = (amount: number) => string;

export interface CategoryAmount {
  name: string;
  value: number;
}

export interface SeriesDef {
  key: string;
  label: string;
}

export interface SeriesPoint {
  label: string;
  values: Record<string, number>;
}

export interface ChartTable {
  caption: string;
  headers: string[];
  rows: string[][];
}

export const SUMMARY_TOP_N = 5;

/** "Spending by category, July 2026: Food ৳12,000 (60%), Transport ৳4,500 (23%), and 3 more ... Total ৳20,000." */
export function summarizeCategories(
  title: string,
  items: CategoryAmount[],
  format: MoneyFormat,
  topN: number = SUMMARY_TOP_N
): string {
  const sorted = items.filter((i) => Number.isFinite(i.value)).sort((a, b) => b.value - a.value);
  if (sorted.length === 0) return `${title}: no data.`;
  const total = sorted.reduce((s, i) => s + i.value, 0);
  const top = sorted.slice(0, topN);
  const rest = sorted.slice(topN);
  const part = (i: CategoryAmount) =>
    total > 0 ? `${i.name} ${format(i.value)} (${Math.round((i.value / total) * 100)}%)` : `${i.name} ${format(i.value)}`;
  let text = `${title}: ${top.map(part).join(", ")}`;
  if (rest.length > 0) {
    const restTotal = rest.reduce((s, i) => s + i.value, 0);
    text += `, and ${rest.length} more ${rest.length === 1 ? "category" : "categories"} totalling ${format(restTotal)}`;
  }
  return `${text}. Total ${format(total)}.`;
}

/**
 * Time-series summary: the range, the latest value of each series and each series' peak.
 * With more series than `topN`, only the largest series (by sum) are described.
 */
export function summarizeSeries(
  title: string,
  points: SeriesPoint[],
  series: SeriesDef[],
  format: MoneyFormat,
  topN: number = SUMMARY_TOP_N
): string {
  if (points.length === 0 || series.length === 0) return `${title}: no data.`;
  const sum = (key: string) => points.reduce((s, p) => s + (p.values[key] ?? 0), 0);
  const ranked = [...series].sort((a, b) => sum(b.key) - sum(a.key));
  const shown = ranked.slice(0, topN);
  const first = points[0];
  const last = points[points.length - 1];
  const range =
    points.length === 1 ? `1 period (${first.label})` : `${points.length} periods, ${first.label} to ${last.label}`;
  const latest = shown.map((s) => `${s.label} ${format(last.values[s.key] ?? 0)}`).join(", ");
  const peaks = shown
    .map((s) => {
      let best = points[0];
      for (const p of points) if ((p.values[s.key] ?? 0) > (best.values[s.key] ?? 0)) best = p;
      return `${s.label} ${format(best.values[s.key] ?? 0)} in ${best.label}`;
    })
    .join("; ");
  const more = ranked.length > shown.length ? ` Showing the top ${shown.length} of ${ranked.length} series.` : "";
  return `${title}: ${range}. Latest, ${last.label}: ${latest}. Peak: ${peaks}.${more}`;
}

export function categoryTable(
  caption: string,
  items: CategoryAmount[],
  format: MoneyFormat,
  amountHeader = "Amount"
): ChartTable {
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const total = sorted.reduce((s, i) => s + i.value, 0);
  return {
    caption,
    headers: ["Category", amountHeader, "Share"],
    rows: sorted.map((i) => [i.name, format(i.value), total > 0 ? `${((i.value / total) * 100).toFixed(1)}%` : "0%"]),
  };
}

export function seriesTable(
  caption: string,
  points: SeriesPoint[],
  series: SeriesDef[],
  format: MoneyFormat,
  periodHeader = "Month"
): ChartTable {
  return {
    caption,
    headers: [periodHeader, ...series.map((s) => s.label)],
    rows: points.map((p) => [p.label, ...series.map((s) => format(p.values[s.key] ?? 0))]),
  };
}
