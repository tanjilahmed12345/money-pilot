"use client";

import { useCallback, useMemo, useState } from "react";
import { useStore } from "@/store";
import { useShallowStore } from "@/hooks/useShallowStore";
import { readDemoBudgetIds, remainingBudgetIds, selectDemoRows, writeDemoBudgetIds, type DemoSelection } from "@/lib/demo-data";

/**
 * Load / remove the demo data set (T31). The writes live in the store (`loadDemoData`,
 * `removeDemoData`) so they keep the optimistic update, ordering and rollback behaviour; this hook
 * adds the remembered demo budget ids (localStorage, kept in sync with React state).
 */
export function useDemoData() {
  const { transactions, savingsGoals, budgets } = useShallowStore((s) => ({
    transactions: s.transactions,
    savingsGoals: s.savingsGoals,
    budgets: s.budgets,
  }));
  const [trackedBudgetIds, setTrackedBudgetIds] = useState<string[]>(() => readDemoBudgetIds());

  const selection = useMemo(
    () => selectDemoRows({ transactions, savingsGoals, budgets }, trackedBudgetIds),
    [transactions, savingsGoals, budgets, trackedBudgetIds]
  );

  /** Adds the sample set. Returns the number of transactions added, or 0 if nothing was loaded. */
  const loadDemo = useCallback((): number => {
    const loaded = useStore.getState().loadDemoData();
    if (!loaded) return 0;
    const next = [...new Set([...readDemoBudgetIds(), ...loaded.budgetIds])];
    writeDemoBudgetIds(next);
    setTrackedBudgetIds(next);
    return loaded.transactions;
  }, []);

  /**
   * Removes only the demo rows in one request. `onSuccess` runs after the server confirmed it; the
   * remembered budget ids are cleared only then, so a failed (rolled back) removal can be retried.
   * Returns the selection being removed, or null when there is nothing to remove.
   */
  const removeDemo = useCallback((onSuccess?: (removed: DemoSelection) => void): DemoSelection | null => {
    return useStore.getState().removeDemoData(readDemoBudgetIds(), (removed) => {
      // Keep ids of any budgets that were not part of this request (over the per-request cap).
      const remaining = remainingBudgetIds(readDemoBudgetIds(), removed.budgetIds);
      writeDemoBudgetIds(remaining);
      setTrackedBudgetIds(remaining);
      onSuccess?.(removed);
    });
  }, []);

  return { selection, hasDemo: selection.total > 0, loadDemo, removeDemo };
}
