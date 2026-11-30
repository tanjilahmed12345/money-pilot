/**
 * Re-run a once-per-period job (apply recurring: per day, net-worth snapshot: per month) when
 * the period rolls over while the tab stays open. Pure policy plus a small timer/listener
 * wrapper; the React hooks only supply `currentKey` and `run`.
 */

/** Check interval for a date change while the tab is open. */
export const RERUN_CHECK_MS = 60_000;

/**
 * Result of one run of a job:
 * - "done": finished for this period; the gate remembers it and resets the backoff.
 * - "skip": nothing to do right now (no items yet, not hydrated) or more work remains but
 *   nothing went wrong. No penalty: the failure count and backoff are untouched, the period is
 *   not marked done, and the normal check cadence applies (next tick or visibilitychange).
 * - "fail": an error. Counts toward the exponential backoff.
 */
export type RerunOutcome = "done" | "skip" | "fail";

/** First wait after a failed run; doubles with every further consecutive failure. */
export const RERUN_BACKOFF_BASE_MS = 60_000;
/** Longest wait between attempts after repeated failures. */
export const RERUN_BACKOFF_MAX_MS = 600_000;

/** Wait before the next attempt after `failures` consecutive failed runs: 1 m, 2 m, 4 m ... 10 m. */
export function backoffMs(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(RERUN_BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 20), RERUN_BACKOFF_MAX_MS);
}

/**
 * True when the job must run for period `now` ("YYYY-MM-DD" or "YYYY-MM"): it never succeeded
 * (`last` null) or last succeeded for a different period. Any difference counts, so a clock
 * moved backwards also re-runs; the server side is idempotent.
 */
export function shouldRerun(last: string | null, now: string): boolean {
  return last === null || last !== now;
}

/** Run state shared across effect re-mounts (React strict mode, `ready` flipping). */
export interface RerunGate {
  /** Period of the last successful run. */
  last: string | null;
  /** A run is in flight. */
  running: boolean;
  /** Consecutive failed runs for `failKey`; reset by a success or a new period. */
  failures: number;
  /** Period the failures were counted for. */
  failKey: string | null;
  /** Epoch ms before which no new attempt starts (backoff). */
  nextAttemptAt: number;
}

export const createRerunGate = (): RerunGate => ({
  last: null,
  running: false,
  failures: 0,
  failKey: null,
  nextAttemptAt: 0,
});

/** Minimal slice of `Document` the watcher needs; injectable for tests. */
export interface VisibilitySource {
  visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface RerunWatcherOptions {
  gate: RerunGate;
  /** Current period key, e.g. todayLocal() or currentMonthKey(). */
  currentKey: () => string;
  /**
   * Do the work for the period; see `RerunOutcome`. A rejection (or a synchronous throw) counts
   * as "fail".
   */
  run: (key: string) => Promise<RerunOutcome>;
  intervalMs?: number;
  /** Defaults to `document` in the browser; null means no visibility listener. */
  visibility?: VisibilitySource | null;
  /** Clock for the backoff; defaults to `Date.now`. */
  now?: () => number;
}

/**
 * Checks at start, on `visibilitychange` to visible, and every `intervalMs` while visible. A
 * check runs the job only if the period changed since the last successful run, no run is in
 * flight and the backoff has elapsed.
 *
 * Backoff: after consecutive failed runs ("fail", a rejection or a throw; a "skip" is not one) the next attempt waits 1 m, 2 m,
 * 4 m ... capped at 10 m (`backoffMs`), so a down server or a persistent error is not hit every
 * minute. A success resets it, and so does a new period key. The wait lives in the gate and is
 * checked by every trigger, so a `visibilitychange` cannot bypass it. A one-shot timer fires
 * when the wait ends (the minute tick alone would add up to a minute of lag).
 *
 * Returns `stop`, which removes the listener and the timers.
 */
export function startRerunWatcher(opts: RerunWatcherOptions): () => void {
  const { gate, currentKey, run, intervalMs = RERUN_CHECK_MS, now = Date.now } = opts;
  const visibility =
    opts.visibility === undefined
      ? typeof document === "undefined"
        ? null
        : document
      : opts.visibility;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const check = () => {
    if (stopped || gate.running) return;
    const key = currentKey();
    if (!shouldRerun(gate.last, key)) return;
    if (gate.failKey !== key) {
      // New period: earlier failures say nothing about it.
      gate.failures = 0;
      gate.failKey = key;
      gate.nextAttemptAt = 0;
    }
    if (now() < gate.nextAttemptAt) return;
    gate.running = true;
    let task: Promise<RerunOutcome>;
    try {
      task = run(key);
    } catch {
      task = Promise.resolve("fail");
    }
    task
      .catch((): RerunOutcome => "fail")
      .then((outcome) => {
        if (outcome === "done") {
          gate.last = key;
          gate.failures = 0;
          gate.nextAttemptAt = 0;
          return;
        }
        if (outcome === "skip") return;
        gate.failures += 1;
        gate.failKey = key;
        const wait = backoffMs(gate.failures);
        gate.nextAttemptAt = now() + wait;
        if (retryTimer !== undefined) clearTimeout(retryTimer);
        if (!stopped) retryTimer = setTimeout(onTick, wait);
      })
      .finally(() => {
        gate.running = false;
      });
  };

  const onVisibility = () => {
    if (visibility?.visibilityState === "visible") check();
  };
  const onTick = () => {
    if (!visibility || visibility.visibilityState === "visible") check();
  };

  visibility?.addEventListener("visibilitychange", onVisibility);
  const timer = setInterval(onTick, intervalMs);
  check();

  return () => {
    stopped = true;
    clearInterval(timer);
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    visibility?.removeEventListener("visibilitychange", onVisibility);
  };
}
