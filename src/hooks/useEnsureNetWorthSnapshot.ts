"use client";

import { useEffect, useRef } from "react";
import { useStore } from "@/store";
import { api } from "@/lib/api";
import { mergeSnapshot } from "@/lib/net-worth-snapshot";
import { currentMonthKey } from "@/utils/dates";

/**
 * Once the store is hydrated, makes sure this month has a net-worth snapshot,
 * on any page (not only /net-worth). The month is the client's local month,
 * because the server runs in UTC; the server validates it and is idempotent
 * (see POST /api/net-worth-snapshots/ensure), so repeated loads, several tabs
 * or a race never create a duplicate.
 *
 * Touches the store only to add the returned snapshot when that month is
 * missing locally. Failures are logged and retried on the next app load.
 */
export function useEnsureNetWorthSnapshot(ready: boolean) {
  const attemptedMonth = useRef<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    const state = useStore.getState();
    if (state.assets.length === 0 && state.liabilities.length === 0) return;

    const month = currentMonthKey();
    if (state.netWorthSnapshots.some((s) => s.month === month)) return;
    if (attemptedMonth.current === month) return;
    attemptedMonth.current = month;

    api.netWorthSnapshots
      .ensure(month)
      .then(({ snapshot }) => {
        if (!snapshot) return;
        useStore.setState((s) => ({
          netWorthSnapshots: mergeSnapshot(s.netWorthSnapshots, snapshot),
        }));
      })
      .catch((err) => {
        attemptedMonth.current = null;
        console.error("[ensureNetWorthSnapshot] Failed:", err instanceof Error ? err.message : err);
      });
  }, [ready]);
}
