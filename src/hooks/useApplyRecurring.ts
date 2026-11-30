"use client";

import { useEffect, useRef } from "react";
import { useStore } from "@/store";
import { api } from "@/lib/api";
import { todayLocal } from "@/utils/dates";

/** Rounds of catch-up per load (each round applies up to 24 occurrences per item). */
const MAX_ROUNDS = 10;

/**
 * Once the store is hydrated, asks the server to apply every recurring item that is due,
 * on any page (not only /recurring). The date is the client's local date because the
 * server runs in UTC. The endpoint is idempotent and race-safe (POST /api/recurring/apply),
 * so reloads, several tabs or a retry after a partial failure never double-apply.
 *
 * Rows the server created are merged into the store (no write-back). `onApplied` gets the
 * number of transactions created by this load and the title of the first one.
 * Failures are logged and retried on the next app load.
 */
export function useApplyRecurring(
  ready: boolean,
  onApplied: (count: number, firstTitle: string) => void
) {
  const started = useRef(false);
  const notify = useRef(onApplied);
  useEffect(() => {
    notify.current = onApplied;
  });

  useEffect(() => {
    if (!ready || started.current) return;
    const state = useStore.getState();
    if (state.recurringTransactions.every((r) => r.paused)) return;
    started.current = true;

    void (async () => {
      let total = 0;
      let firstTitle = "";
      try {
        for (let round = 0; round < MAX_ROUNDS; round++) {
          const result = await api.recurring.apply({ today: todayLocal() });
          useStore.getState().applyRecurringResult(result);
          if (result.applied > 0 && !firstTitle) {
            const createdTitle = result.transactions[0]?.title;
            firstTitle = createdTitle ?? "";
          }
          total += result.applied;
          if (result.truncated.length === 0) break;
        }
      } catch (err) {
        started.current = false;
        console.error("[applyRecurring] Failed:", err instanceof Error ? err.message : err);
      }
      if (total > 0) notify.current(total, firstTitle);
    })();
  }, [ready]);
}
