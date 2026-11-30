"use client";

import { useEffect, useRef } from "react";
import { useStore } from "@/store";
import { api } from "@/lib/api";
import { todayLocal } from "@/utils/dates";
import { createRerunGate, startRerunWatcher, type RerunGate } from "@/lib/rerun-watcher";
import { runRecurringApply } from "@/lib/rerun-jobs";

/**
 * Once the store is hydrated, asks the server to apply every recurring item that is due,
 * on any page (not only /recurring). The date is the client's local date because the
 * server runs in UTC. The endpoint is idempotent and race-safe (POST /api/recurring/apply),
 * so reloads, several tabs or a retry after a partial failure never double-apply.
 *
 * Runs on load and again when the local date changes while the tab is open (checked on
 * `visibilitychange` to visible and once a minute), but only if the date differs from the
 * last successful run, and never two at once (see `startRerunWatcher`).
 *
 * Rows the server created are merged into the store (no write-back; see applyRecurringResult).
 * `onApplied` gets the number of transactions created by a run and the title of the first one.
 * A failed, skipped or unfinished run is tried again with exponential backoff (see
 * `startRerunWatcher`). The loop itself lives in `runRecurringApply` (src/lib/rerun-jobs.ts).
 */
export function useApplyRecurring(
  ready: boolean,
  onApplied: (count: number, firstTitle: string) => void
) {
  const gate = useRef<RerunGate | null>(null);
  const notify = useRef(onApplied);
  useEffect(() => {
    notify.current = onApplied;
  });

  useEffect(() => {
    if (!ready) return;
    gate.current ??= createRerunGate();
    return startRerunWatcher({
      gate: gate.current,
      currentKey: todayLocal,
      run: () =>
        runRecurringApply({
          nothingToApply: () => useStore.getState().recurringTransactions.every((r) => r.paused),
          today: todayLocal,
          apply: api.recurring.apply,
          merge: (result) => useStore.getState().applyRecurringResult(result),
          notify: (count, firstTitle) => notify.current(count, firstTitle),
        }),
    });
  }, [ready]);
}
