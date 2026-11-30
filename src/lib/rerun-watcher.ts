/**
 * Re-run a once-per-period job (apply recurring: per day, net-worth snapshot: per month) when
 * the period rolls over while the tab stays open. Pure policy plus a small timer/listener
 * wrapper; the React hooks only supply `currentKey` and `run`.
 */

/** Check interval for a date change while the tab is open. */
export const RERUN_CHECK_MS = 60_000;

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
}

export const createRerunGate = (): RerunGate => ({ last: null, running: false });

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
   * Do the work for the period. Resolve true when it is done for this period (the gate then
   * remembers it); false when it was skipped or failed (it is tried again on the next check).
   * A rejection counts as false.
   */
  run: (key: string) => Promise<boolean>;
  intervalMs?: number;
  /** Defaults to `document` in the browser; null means no visibility listener. */
  visibility?: VisibilitySource | null;
}

/**
 * Checks at start, on `visibilitychange` to visible, and every `intervalMs` while visible. A
 * check runs the job only if the period changed since the last successful run and no run is in
 * flight. Returns `stop`, which removes the listener and the timer.
 */
export function startRerunWatcher(opts: RerunWatcherOptions): () => void {
  const { gate, currentKey, run, intervalMs = RERUN_CHECK_MS } = opts;
  const visibility =
    opts.visibility === undefined
      ? typeof document === "undefined"
        ? null
        : document
      : opts.visibility;
  let stopped = false;

  const check = () => {
    if (stopped || gate.running) return;
    const key = currentKey();
    if (!shouldRerun(gate.last, key)) return;
    gate.running = true;
    let task: Promise<boolean>;
    try {
      task = run(key);
    } catch {
      task = Promise.resolve(false);
    }
    task
      .catch(() => false)
      .then((ok) => {
        if (ok) gate.last = key;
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
    visibility?.removeEventListener("visibilitychange", onVisibility);
  };
}
