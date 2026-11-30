import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RERUN_BACKOFF_MAX_MS,
  RERUN_CHECK_MS,
  backoffMs,
  createRerunGate,
  shouldRerun,
  startRerunWatcher,
  type RerunOutcome,
  type VisibilitySource,
} from "./rerun-watcher";

describe("shouldRerun", () => {
  it("runs when it never succeeded", () => {
    expect(shouldRerun(null, "2026-12-01")).toBe(true);
    expect(shouldRerun(null, "2026-12")).toBe(true);
  });
  it("does not run twice for the same day or month", () => {
    expect(shouldRerun("2026-12-01", "2026-12-01")).toBe(false);
    expect(shouldRerun("2026-12", "2026-12")).toBe(false);
  });
  it("runs when the day or month changed (also across a year, or a clock moved back)", () => {
    expect(shouldRerun("2026-12-01", "2026-12-02")).toBe(true);
    expect(shouldRerun("2026-12", "2027-01")).toBe(true);
    expect(shouldRerun("2026-12-02", "2026-12-01")).toBe(true);
  });
});

function fakeDoc(state = "visible") {
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: state,
    addEventListener: vi.fn((_t: string, l: () => void) => void listeners.add(l)),
    removeEventListener: vi.fn((_t: string, l: () => void) => void listeners.delete(l)),
    fire(next: string) {
      doc.visibilityState = next;
      for (const l of [...listeners]) l();
    },
    count: () => listeners.size,
  };
  return doc satisfies VisibilitySource & Record<string, unknown>;
}

describe("startRerunWatcher", () => {
  let day = "2026-12-01";
  beforeEach(() => {
    vi.useFakeTimers();
    day = "2026-12-01";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (run: (key: string) => Promise<RerunOutcome>, doc = fakeDoc()) => {
    const gate = createRerunGate();
    const stop = startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    return { gate, stop, doc };
  };

  it("runs once at start and not again while the day is unchanged", async () => {
    const run = vi.fn().mockResolvedValue("done");
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 5);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("2026-12-01");
    expect(gate.last).toBe("2026-12-01");
  });

  it("re-runs on the once-a-minute check after the day rolls over", async () => {
    const run = vi.fn().mockResolvedValue("done");
    setup(run);
    await vi.advanceTimersByTimeAsync(0);
    day = "2026-12-02";
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("2026-12-02");
  });

  it("re-runs on visibilitychange to visible, not when it turns hidden", async () => {
    const run = vi.fn().mockResolvedValue("done");
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    day = "2026-12-02";
    doc.fire("hidden");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("visibilitychange with an unchanged day does nothing", async () => {
    const run = vi.fn().mockResolvedValue("done");
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    doc.fire("hidden");
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("the timer does not run while the tab is hidden", async () => {
    const run = vi.fn().mockResolvedValue("done");
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    doc.visibilityState = "hidden";
    day = "2026-12-02";
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 3);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never starts a second run while one is in flight", async () => {
    let finish!: (ok: RerunOutcome) => void;
    const run = vi.fn(() => new Promise<RerunOutcome>((r) => (finish = r)));
    const { doc, gate } = setup(run);
    day = "2026-12-02";
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 3);
    expect(run).toHaveBeenCalledTimes(1);
    expect(gate.running).toBe(true);
    finish("done");
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.running).toBe(false);
    // The in-flight run was for the day it started on; the new day gets its own run next.
    expect(gate.last).toBe("2026-12-01");
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("2026-12-02");
  });

  it("a failed run is retried after the backoff, a rejection too", async () => {
    const run = vi.fn().mockResolvedValueOnce("fail").mockRejectedValueOnce(new Error("boom")).mockResolvedValue("done");
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.last).toBeNull();
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS); // 1 m backoff over
    expect(run).toHaveBeenCalledTimes(2);
    expect(gate.last).toBeNull();
    expect(gate.running).toBe(false);
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 2); // 2 m backoff over
    expect(run).toHaveBeenCalledTimes(3);
    expect(gate.last).toBe("2026-12-01");
  });

  it("a synchronous throw in run is contained and does not wedge the gate", async () => {
    const run = vi.fn(() => {
      throw new Error("sync");
    });
    const { gate } = setup(run as unknown as (k: string) => Promise<RerunOutcome>);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.running).toBe(false);
    expect(gate.last).toBeNull();
  });

  it("stop removes the listener and the timer", async () => {
    const run = vi.fn().mockResolvedValue("done");
    const { stop, doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(doc.count()).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(doc.count()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    day = "2026-12-02";
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("a shared gate survives a restart (strict mode) without a duplicate run", async () => {
    const run = vi.fn().mockResolvedValue("done");
    const gate = createRerunGate();
    const doc = fakeDoc();
    const stop = startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    stop();
    startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("works without a document (no listener, timer still runs)", async () => {
    const run = vi.fn().mockResolvedValue("done");
    const gate = createRerunGate();
    startRerunWatcher({ gate, currentKey: () => day, run, visibility: null });
    await vi.advanceTimersByTimeAsync(0);
    day = "2026-12-02";
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("backoffMs", () => {
  it("doubles from one minute and is capped at ten", () => {
    expect([1, 2, 3, 4, 5, 6, 50, 1000].map(backoffMs)).toEqual([
      60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000, 600_000,
    ]);
    expect(RERUN_BACKOFF_MAX_MS).toBe(600_000);
  });
  it("is zero without failures", () => {
    expect(backoffMs(0)).toBe(0);
    expect(backoffMs(-1)).toBe(0);
  });
});

describe("startRerunWatcher backoff", () => {
  let day = "2026-12-01";
  const MIN = 60_000;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    day = "2026-12-01";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (run: (key: string) => Promise<RerunOutcome>, doc = fakeDoc()) => {
    const gate = createRerunGate();
    const stop = startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    return { gate, stop, doc };
  };
  const failing = () => vi.fn().mockResolvedValue("fail");

  it("waits 1, 2, 4, 8 then 10 minutes between consecutive failures", async () => {
    const run = failing();
    const { gate } = setup(run);
    const at: number[] = [];
    const t0 = Date.now();
    run.mockImplementation(async () => {
      at.push((Date.now() - t0) / MIN);
      return false;
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(40 * MIN);
    // First call was made before the spy was swapped (at 0); then 1, 3, 7, 15, 25, 35 minutes.
    expect(at).toEqual([1, 3, 7, 15, 25, 35]);
    expect(gate.failures).toBe(7);
  });

  it("does not run again while the backoff is pending, even across the minute ticks", async () => {
    const run = failing();
    setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MIN - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    // Second wait is 2 minutes: the tick at 2 m does not run, the timer at 3 m does.
    await vi.advanceTimersByTimeAsync(MIN);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(MIN - 1);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("a quick tab switch (visibilitychange) cannot bypass the backoff", async () => {
    const run = failing();
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    doc.fire("hidden");
    doc.fire("visible");
    doc.fire("hidden");
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    // Once the wait is over, a tab switch does run it.
    await vi.advanceTimersByTimeAsync(MIN);
    expect(run).toHaveBeenCalledTimes(2);
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2); // 2 m backoff now pending
  });

  it("a visibilitychange after the wait ended runs without waiting for the timer or tick", async () => {
    const run = failing();
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    doc.visibilityState = "hidden"; // timers skip while hidden
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(run).toHaveBeenCalledTimes(1);
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("a success resets the backoff", async () => {
    const run = vi.fn().mockResolvedValueOnce("fail").mockResolvedValueOnce("fail").mockResolvedValueOnce("done");
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(3 * MIN);
    expect(run).toHaveBeenCalledTimes(3);
    expect(gate).toMatchObject({ last: "2026-12-01", failures: 0, nextAttemptAt: 0 });
    // Next day fails once: back to the 1 minute step, not 4.
    day = "2026-12-02";
    run.mockResolvedValue("fail");
    await vi.advanceTimersByTimeAsync(MIN); // tick picks up the new day
    expect(run).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(run).toHaveBeenCalledTimes(5);
  });

  it("a new period key resets the backoff and runs at the next check", async () => {
    const run = failing();
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(MIN); // second failure, 2 m wait pending
    expect(gate.failures).toBe(2);
    expect(run).toHaveBeenCalledTimes(2);
    day = "2026-12-02";
    await vi.advanceTimersByTimeAsync(MIN); // next tick, well inside the old wait
    expect(run).toHaveBeenCalledTimes(3);
    expect(run).toHaveBeenLastCalledWith("2026-12-02");
    expect(gate.failures).toBe(1);
    expect(gate.failKey).toBe("2026-12-02");
  });

  it("a new period via visibilitychange runs immediately despite a pending backoff", async () => {
    const run = failing();
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    day = "2026-12-02";
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("a rejection and a synchronous throw back off like a false", async () => {
    const run = vi.fn().mockRejectedValue(new Error("boom"));
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.failures).toBe(1);
    const sync = vi.fn(() => {
      throw new Error("sync");
    });
    const gate2 = createRerunGate();
    startRerunWatcher({ gate: gate2, currentKey: () => day, run: sync as never, visibility: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(gate2.failures).toBe(1);
    expect(gate2.nextAttemptAt).toBe(Date.now() + MIN);
  });

  it("the backoff survives a restart because it lives in the gate", async () => {
    const run = failing();
    const gate = createRerunGate();
    const doc = fakeDoc();
    const stop = startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("stop cancels the pending retry timer", async () => {
    const run = failing();
    const { stop } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(2); // interval + retry
    stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("uses an injected clock", async () => {
    let t = 1_000;
    const run = failing();
    const gate = createRerunGate();
    startRerunWatcher({ gate, currentKey: () => day, run, visibility: null, now: () => t });
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.nextAttemptAt).toBe(1_000 + MIN);
    t += MIN;
    await vi.advanceTimersByTimeAsync(MIN);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("startRerunWatcher skip outcome (no penalty)", () => {
  let day = "2026-12-01";
  const MIN = 60_000;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    day = "2026-12-01";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (run: (key: string) => Promise<RerunOutcome>, doc = fakeDoc()) => {
    const gate = createRerunGate();
    const stop = startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    return { gate, stop, doc };
  };

  it("a skip does not count as a failure, does not mark the period done and does not set a backoff", async () => {
    const run = vi.fn().mockResolvedValue("skip");
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    expect(gate).toMatchObject({ last: null, failures: 0, nextAttemptAt: 0, running: false });
    expect(vi.getTimerCount()).toBe(1); // the interval only, no retry timer
  });

  it("keeps the normal 60 s cadence while skipping, however long it goes on", async () => {
    const run = vi.fn().mockResolvedValue("skip");
    setup(run);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(run).toHaveBeenCalledTimes(11); // start + one per minute
  });

  it("picks the job up within a minute once there is something to do (first item added)", async () => {
    const run = vi.fn().mockResolvedValueOnce("skip").mockResolvedValue("done");
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(run).toHaveBeenCalledTimes(2);
    expect(gate.last).toBe("2026-12-01");
  });

  it("a visibilitychange after a skip runs at once (nothing to bypass)", async () => {
    const run = vi.fn().mockResolvedValueOnce("skip").mockResolvedValue("done");
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    doc.fire("hidden");
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("a skip leaves an existing failure count and backoff untouched", async () => {
    const run = vi.fn().mockResolvedValueOnce("fail").mockResolvedValue("skip");
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.failures).toBe(1);
    const until = gate.nextAttemptAt;
    await vi.advanceTimersByTimeAsync(MIN - 1); // still waiting: nothing runs
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * MIN); // the wait is over; every check skips
    expect(run.mock.calls.length).toBeGreaterThan(1);
    expect(gate).toMatchObject({ last: null, failures: 1, nextAttemptAt: until });
  });

  it("a failure after skips starts the backoff at the first step", async () => {
    const run = vi.fn().mockResolvedValueOnce("skip").mockResolvedValueOnce("skip").mockResolvedValue("fail");
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(run).toHaveBeenCalledTimes(3);
    expect(gate.failures).toBe(1);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(run).toHaveBeenCalledTimes(4);
  });
});
