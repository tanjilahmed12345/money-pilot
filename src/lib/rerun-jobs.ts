/**
 * The bodies of the once-per-period jobs behind `useApplyRecurring` and
 * `useEnsureNetWorthSnapshot`, with their store/API/toast dependencies injected so the logic
 * (round loop, "finished" semantics, notification, early returns) is testable without React.
 * Each returns the `run` result `startRerunWatcher` expects: true when the job is done for the
 * period, false when it was skipped, failed or is unfinished (it is then retried with backoff).
 */
import type { RecurringApplyResult } from "@/lib/api";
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
 * - Nothing to apply: false, no request.
 * - Finished = a round came back with nothing truncated. Hitting the round cap, or an error in
 *   any round, is unfinished (false), so the next attempt continues.
 * - Replies are merged as they arrive, so work done before an error is kept.
 * - `notify` runs once if anything was created, also when a later round failed.
 * - Items the server `skipped` (squatted occurrence id) are not truncated, so they do not make
 *   the run loop; they stay due and are reported only as a count in the log.
 */
export async function runRecurringApply(deps: RecurringRunDeps): Promise<boolean> {
  const { maxRounds = MAX_APPLY_ROUNDS } = deps;
  if (deps.nothingToApply()) return false;
  let total = 0;
  let firstTitle = "";
  let finished = false;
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
    console.error("[applyRecurring] Failed:", err instanceof Error ? err.message : err);
  }
  if (skipped > 0) console.warn("[applyRecurring] items skipped by the server:", skipped);
  if (total > 0) deps.notify(total, firstTitle);
  return finished;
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
 * - No assets and no liabilities (not hydrated, or a new user): false, no request.
 * - The store already has the month: true, no request.
 * - Otherwise ask the server (idempotent); merge the snapshot if one came back; true. A null
 *   snapshot still counts as done. A failure is logged and is false.
 */
export async function runEnsureSnapshot(month: string, deps: SnapshotEnsureDeps): Promise<boolean> {
  const state = deps.state();
  if (state.assets.length === 0 && state.liabilities.length === 0) return false;
  if (state.netWorthSnapshots.some((s) => s.month === month)) return true;
  try {
    const { snapshot } = await deps.ensure(month);
    if (snapshot) deps.merge(snapshot);
    return true;
  } catch (err) {
    console.error("[ensureNetWorthSnapshot] Failed:", err instanceof Error ? err.message : err);
    return false;
  }
}
