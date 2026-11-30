/**
 * The bodies of the once-per-period jobs behind `useApplyRecurring` and
 * `useEnsureNetWorthSnapshot`, with their store/API/toast dependencies injected so the logic
 * (round loop, "finished" semantics, notification, early returns) is testable without React.
 * Each returns the `RerunOutcome` `startRerunWatcher` expects: "done" when the job is done for the
 * period, "skip" when there was nothing to do (no penalty), "fail" on an error (backoff).
 */
import type { RecurringApplyResult } from "@/lib/api";
import type { RerunOutcome } from "@/lib/rerun-watcher";
import type { NetWorthSnapshot } from "@/types";

/** Rounds of catch-up per run (each round applies up to 24 occurrences per item). */
export const MAX_APPLY_ROUNDS = 10;

export interface RecurringRunDeps {
  /** True when no recurring item could be applied (none, or all paused): nothing to ask the server. */
  nothingToApply: () => boolean;
  /** The client's local date, read fresh for every round. */
  today: () => string;
  apply: (req: { today: string }) => Promise<RecurringApplyResult>;
  /** Merge a reply into the store. */
  merge: (result: RecurringApplyResult) => void;
  /** Called once with the total created and the title of the first created transaction. */
  notify: (count: number, firstTitle: string) => void;
  maxRounds?: number;
}

/**
 * Ask the server to apply due recurring items, repeating while it reports truncated items (more
 * overdue occurrences than one call applies), at most `maxRounds` times.
 *
 * - Nothing to apply (no items, or all paused): "skip", no request. Not a failure, so a user who
 *   adds their first item is picked up at the next normal check.
 * - A round that came back with nothing truncated: "done".
 * - Hitting the round cap without an error: "skip" (more is due; the next check continues, no
 *   backoff because nothing went wrong).
 * - An error in any round: "fail" (backoff).
 * - Replies are merged as they arrive, so work done before an error is kept.
 * - `notify` runs once if anything was created, also when a later round failed.
 * - Items the server `skipped` (squatted occurrence id) are not truncated, so they do not make
 *   the run loop; they stay due and are reported only as a count in the log.
 */
export async function runRecurringApply(deps: RecurringRunDeps): Promise<RerunOutcome> {
  const { maxRounds = MAX_APPLY_ROUNDS } = deps;
  if (deps.nothingToApply()) return "skip";
  let total = 0;
  let firstTitle = "";
  let finished = false;
  let failed = false;
  let skipped = 0;
  try {
    for (let round = 0; round < maxRounds; round++) {
      const result = await deps.apply({ today: deps.today() });
      deps.merge(result);
      if (result.applied > 0 && !firstTitle) firstTitle = result.transactions[0]?.title ?? "";
      total += result.applied;
      skipped = Math.max(skipped, result.skipped?.length ?? 0);
      if (result.truncated.length === 0) {
        finished = true;
        break;
      }
    }
  } catch (err) {
    failed = true;
    console.error("[applyRecurring] Failed:", err instanceof Error ? err.message : err);
  }
  if (skipped > 0) console.warn("[applyRecurring] items skipped by the server:", skipped);
  if (total > 0) deps.notify(total, firstTitle);
  if (failed) return "fail";
  return finished ? "done" : "skip";
}

export interface SnapshotEnsureDeps {
  state: () => { assets: unknown[]; liabilities: unknown[]; netWorthSnapshots: { month: string }[] };
  ensure: (month: string) => Promise<{ created: boolean; snapshot: NetWorthSnapshot | null }>;
  /** Add a server-created snapshot to the store. */
  merge: (snapshot: NetWorthSnapshot) => void;
}

/**
 * Make sure `month` has a net-worth snapshot.
 *
 * - No assets and no liabilities (not hydrated, or a new user): "skip", no request, no backoff.
 * - The store already has the month: "done", no request.
 * - Otherwise ask the server (idempotent); merge the snapshot if one came back; "done". A null
 *   snapshot still counts as done. A failure is logged and is "fail".
 */
export async function runEnsureSnapshot(month: string, deps: SnapshotEnsureDeps): Promise<RerunOutcome> {
  const state = deps.state();
  if (state.assets.length === 0 && state.liabilities.length === 0) return "skip";
  if (state.netWorthSnapshots.some((s) => s.month === month)) return "done";
  try {
    const { snapshot } = await deps.ensure(month);
    if (snapshot) deps.merge(snapshot);
    return "done";
  } catch (err) {
    console.error("[ensureNetWorthSnapshot] Failed:", err instanceof Error ? err.message : err);
    return "fail";
  }
}
