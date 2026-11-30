"use client";

import { useCallback, useMemo, useState } from "react";
import { useStore } from "@/store";
import { useShallowStore } from "@/hooks/useShallowStore";
import {
  generateDemoData,
  readDemoBudgetIds,
  selectDemoRows,
  writeDemoBudgetIds,
} from "@/lib/demo-data";

/**
 * Load / remove the demo data set (T31) through the store's own actions, so every write keeps
 * the optimistic update, per-row ordering and "Couldn't save. Retry?" behaviour.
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

  /** Adds the sample set. Returns the number of transactions added (0 if the user has data). */
  const loadDemo = useCallback((): number => {
    const s = useStore.getState();
    // Demo data is for an empty account only; never mix it into the user's own records.
    if (s.transactions.length > 0) return 0;

    const data = generateDemoData({ categories: s.categories, existingBudgets: s.budgets });
    // One request for all transactions.
    s.importTransactions(data.transactions);
    s.addSavingsGoal(data.goal);

    // Budgets have no marker column: remember the ids this call creates. setBudget applies to the
    // store synchronously, so the new row can be read straight back. generateDemoData skipped any
    // (category, month) the user already budgets, so these are always new rows.
    const created: string[] = [];
    for (const b of data.budgets) {
      useStore.getState().setBudget(b.category, b.amount, b.month);
      const row = useStore
        .getState()
        .budgets.find((x) => x.category === b.category && x.month === b.month);
      if (row) created.push(row.id);
    }
    const next = [...new Set([...readDemoBudgetIds(), ...created])];
    writeDemoBudgetIds(next);
    setTrackedBudgetIds(next);
    return data.transactions.length;
  }, []);

  /** Deletes only the demo rows. Returns what was removed. */
  const removeDemo = useCallback(() => {
    const s = useStore.getState();
    const tracked = readDemoBudgetIds();
    const sel = selectDemoRows(s, tracked);
    // There is no bulk delete by id (DELETE /api/transactions wipes everything), so each demo row
    // goes through its own store action.
    for (const id of sel.transactionIds) s.deleteTransaction(id);
    for (const id of sel.goalIds) s.deleteSavingsGoal(id);
    for (const id of sel.budgetIds) s.deleteBudget(id);
    writeDemoBudgetIds([]);
    setTrackedBudgetIds([]);
    return sel;
  }, []);

  return { selection, hasDemo: selection.total > 0, loadDemo, removeDemo };
}
