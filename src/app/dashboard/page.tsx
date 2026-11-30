"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { StatCards } from "@/components/dashboard/StatCards";
import { RecentTransactions } from "@/components/dashboard/RecentTransactions";
import { MonthlyComparison } from "@/components/dashboard/MonthlyComparison";
import { TopSpending } from "@/components/dashboard/TopSpending";
import { StatsBar } from "@/components/dashboard/StatsBar";
import { BudgetAlerts } from "@/components/dashboard/BudgetAlerts";
import { SpendingAnomalyAlerts } from "@/components/dashboard/SpendingAnomalyAlerts";
import { AiSpendingSummary } from "@/components/dashboard/AiSpendingSummary";
import { DueThisWeek } from "@/components/dashboard/DueThisWeek";
import { GetStartedCard } from "@/components/dashboard/GetStartedCard";
import { DemoDataBanner } from "@/components/dashboard/DemoDataBanner";
import { ChartSkeleton } from "@/components/ui/Skeleton";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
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
  const { selection, hasDemo, loadDemo, removeDemo } = useDemoData();
  const [confirmRemoveDemo, setConfirmRemoveDemo] = useState(false);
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

  // Loading or removing swaps the layout and unmounts the button that was clicked, so focus would
  // fall back to <body>. Move it to the page heading instead (a render later, once it is mounted).
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0) headingRef.current?.focus();
  }, [focusRequest]);

  const handleLoadDemo = () => {
    const added = loadDemo();
    if (added > 0) {
      toast(`Loaded ${added} demo transactions`, "success");
      setFocusRequest((n) => n + 1);
    }
  };

  const handleRemoveDemo = () => {
    setConfirmRemoveDemo(false);
    // The success toast waits for the server; a failure rolls the rows back and shows the retry toast.
    const started = removeDemo((removed) => {
      const n = removed.transactionIds.length;
      toast(`Removed demo data (${n} transaction${n === 1 ? "" : "s"})`, "success");
    });
    if (started) setFocusRequest((n) => n + 1);
  };

  const heading = (
    <h2 ref={headingRef} tabIndex={-1} className="sr-only focus:outline-none">
      {shouldShowGetStarted({ transactionCount, dismissed }) ? "Getting started" : "Dashboard overview"}
    </h2>
  );

  // A brand-new, empty account sees only the card: zero-value stats and empty charts are noise.
  if (shouldShowGetStarted({ transactionCount, dismissed })) {
    return (
      <div className="space-y-6">
        {heading}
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
      {heading}
      {hasDemo && <DemoDataBanner onRemove={() => setConfirmRemoveDemo(true)} />}
      <ConfirmDialog
        open={confirmRemoveDemo && hasDemo}
        title="Remove demo data?"
        description={`This deletes the sample data: ${selection.transactionIds.length} transaction${selection.transactionIds.length === 1 ? "" : "s"}${
          selection.budgetIds.length > 0 ? `, ${selection.budgetIds.length} budget${selection.budgetIds.length === 1 ? "" : "s"}` : ""
        }${selection.goalIds.length > 0 ? ` and ${selection.goalIds.length} savings goal${selection.goalIds.length === 1 ? "" : "s"}` : ""}. Your own entries are not touched. This cannot be undone.`}
        confirmLabel="Remove demo data"
        onCancel={() => setConfirmRemoveDemo(false)}
        onConfirm={handleRemoveDemo}
      />
      <div id="budget-alerts"><BudgetAlerts /></div>
      <div id="spending-anomalies"><SpendingAnomalyAlerts /></div>
      <div id="due-this-week" className="empty:hidden"><DueThisWeek /></div>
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
