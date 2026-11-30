"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { StatCards } from "@/components/dashboard/StatCards";
import { RecentTransactions } from "@/components/dashboard/RecentTransactions";
import { MonthlyComparison } from "@/components/dashboard/MonthlyComparison";
import { TopSpending } from "@/components/dashboard/TopSpending";
import { StatsBar } from "@/components/dashboard/StatsBar";
import { BudgetAlerts } from "@/components/dashboard/BudgetAlerts";
import { SpendingAnomalyAlerts } from "@/components/dashboard/SpendingAnomalyAlerts";
import { AiSpendingSummary } from "@/components/dashboard/AiSpendingSummary";
import { GetStartedCard } from "@/components/dashboard/GetStartedCard";
import { DemoDataBanner } from "@/components/dashboard/DemoDataBanner";
import { ChartSkeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toast";
import { useShallowStore } from "@/hooks/useShallowStore";
import { useDemoData } from "@/hooks/useDemoData";
import { readDismissed, reconcileDismissed, shouldShowGetStarted, writeDismissed } from "@/lib/get-started";

const SpendingBreakdown = dynamic(
  () => import("@/components/dashboard/SpendingBreakdown").then((m) => m.SpendingBreakdown),
  { ssr: false, loading: () => <ChartSkeleton /> }
);

const CashFlowTrend = dynamic(
  () => import("@/components/dashboard/CashFlowTrend").then((m) => m.CashFlowTrend),
  { ssr: false, loading: () => <ChartSkeleton /> }
);

export default function DashboardPage() {
  const { transactionCount, budgetCount } = useShallowStore((s) => ({
    transactionCount: s.transactions.length,
    budgetCount: s.budgets.length,
  }));
  const { toast } = useToast();
  const { hasDemo, loadDemo, removeDemo } = useDemoData();
  const [dismissed, setDismissed] = useState(() => readDismissed());

  // Forget the dismissal once there is data, so the card returns if the data is emptied again.
  useEffect(() => {
    if (reconcileDismissed(transactionCount, dismissed) !== dismissed) {
      setDismissed(false);
      writeDismissed(false);
    } else if (transactionCount > 0) {
      writeDismissed(false); // also clears a flag left by another tab
    }
  }, [transactionCount, dismissed]);

  const handleDismiss = () => {
    setDismissed(true);
    writeDismissed(true);
  };

  const handleLoadDemo = () => {
    const added = loadDemo();
    if (added > 0) toast(`Loaded ${added} demo transactions`, "success");
  };

  const handleRemoveDemo = () => {
    const removed = removeDemo();
    toast(
      removed.transactionIds.length === 1
        ? "Removed demo data (1 transaction)"
        : `Removed demo data (${removed.transactionIds.length} transactions)`,
      "success"
    );
  };

  // A brand-new, empty account sees only the card: zero-value stats and empty charts are noise.
  if (shouldShowGetStarted({ transactionCount, dismissed })) {
    return (
      <div className="space-y-6">
        <GetStartedCard
          transactionCount={transactionCount}
          budgetCount={budgetCount}
          onDismiss={handleDismiss}
          onLoadDemo={handleLoadDemo}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {hasDemo && <DemoDataBanner onRemove={handleRemoveDemo} />}
      <div id="budget-alerts"><BudgetAlerts /></div>
      <div id="spending-anomalies"><SpendingAnomalyAlerts /></div>
      <div id="stat-cards"><StatCards /></div>
      <div id="stats-bar"><StatsBar /></div>
      <div id="recent-transactions" className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <RecentTransactions />
        <div className="space-y-6">
          <div id="month-comparison"><MonthlyComparison /></div>
          <div id="top-spending"><TopSpending /></div>
        </div>
      </div>
      <div id="charts" className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div id="spending-breakdown"><SpendingBreakdown /></div>
        <div id="cash-flow-trend"><CashFlowTrend /></div>
      </div>
      <div id="ai-insight"><AiSpendingSummary /></div>
    </div>
  );
}
