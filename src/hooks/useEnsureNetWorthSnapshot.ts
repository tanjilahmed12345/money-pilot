"use client";

import { useEffect, useRef } from "react";
import { useStore } from "@/store";
import { api } from "@/lib/api";
import { currentMonthKey } from "@/utils/dates";
import { createRerunGate, startRerunWatcher, type RerunGate } from "@/lib/rerun-watcher";
import { runEnsureSnapshot } from "@/lib/rerun-jobs";

/**
 * Once the store is hydrated, makes sure this month has a net-worth snapshot,
 * on any page (not only /net-worth). The month is the client's local month,
 * because the server runs in UTC; the server validates it and is idempotent
 * (see POST /api/net-worth-snapshots/ensure), so repeated loads, several tabs
 * or a race never create a duplicate.
 *
 * Runs on load and again when the local month changes while the tab is open (checked on
 * `visibilitychange` to visible and once a minute), only if the month differs from the last
 * successful run and never two at once (see `startRerunWatcher`).
 *
 * Touches the store only through `mergeServerSnapshot`, which adds the returned
 * snapshot when that month is missing locally. A failed or skipped run (nothing tracked yet)
 * is tried again with exponential backoff (see `startRerunWatcher`). The body lives in
 * `runEnsureSnapshot` (src/lib/rerun-jobs.ts).
 */
export function useEnsureNetWorthSnapshot(ready: boolean) {
  const gate = useRef<RerunGate | null>(null);

  useEffect(() => {
    if (!ready) return;
    gate.current ??= createRerunGate();
    return startRerunWatcher({
      gate: gate.current,
      currentKey: currentMonthKey,
      run: (month) =>
        runEnsureSnapshot(month, {
          state: () => useStore.getState(),
          ensure: api.netWorthSnapshots.ensure,
          merge: (snapshot) => useStore.getState().mergeServerSnapshot(snapshot),
        }),
    });
  }, [ready]);
}
