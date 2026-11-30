import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RERUN_CHECK_MS,
  createRerunGate,
  shouldRerun,
  startRerunWatcher,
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

  const setup = (run: (key: string) => Promise<boolean>, doc = fakeDoc()) => {
    const gate = createRerunGate();
    const stop = startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    return { gate, stop, doc };
  };

  it("runs once at start and not again while the day is unchanged", async () => {
    const run = vi.fn().mockResolvedValue(true);
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 5);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("2026-12-01");
    expect(gate.last).toBe("2026-12-01");
  });

  it("re-runs on the once-a-minute check after the day rolls over", async () => {
    const run = vi.fn().mockResolvedValue(true);
    setup(run);
    await vi.advanceTimersByTimeAsync(0);
    day = "2026-12-02";
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("2026-12-02");
  });

  it("re-runs on visibilitychange to visible, not when it turns hidden", async () => {
    const run = vi.fn().mockResolvedValue(true);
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
    const run = vi.fn().mockResolvedValue(true);
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    doc.fire("hidden");
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("the timer does not run while the tab is hidden", async () => {
    const run = vi.fn().mockResolvedValue(true);
    const { doc } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    doc.visibilityState = "hidden";
    day = "2026-12-02";
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 3);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never starts a second run while one is in flight", async () => {
    let finish!: (ok: boolean) => void;
    const run = vi.fn(() => new Promise<boolean>((r) => (finish = r)));
    const { doc, gate } = setup(run);
    day = "2026-12-02";
    doc.fire("visible");
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS * 3);
    expect(run).toHaveBeenCalledTimes(1);
    expect(gate.running).toBe(true);
    finish(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.running).toBe(false);
    // The in-flight run was for the day it started on; the new day gets its own run next.
    expect(gate.last).toBe("2026-12-01");
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith("2026-12-02");
  });

  it("a failed or skipped run (false) is retried at the next check, a rejection too", async () => {
    const run = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("boom")).mockResolvedValue(true);
    const { gate } = setup(run);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.last).toBeNull();
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(gate.last).toBeNull();
    expect(gate.running).toBe(false);
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(run).toHaveBeenCalledTimes(3);
    expect(gate.last).toBe("2026-12-01");
  });

  it("a synchronous throw in run is contained and does not wedge the gate", async () => {
    const run = vi.fn(() => {
      throw new Error("sync");
    });
    const { gate } = setup(run as unknown as (k: string) => Promise<boolean>);
    await vi.advanceTimersByTimeAsync(0);
    expect(gate.running).toBe(false);
    expect(gate.last).toBeNull();
  });

  it("stop removes the listener and the timer", async () => {
    const run = vi.fn().mockResolvedValue(true);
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
    const run = vi.fn().mockResolvedValue(true);
    const gate = createRerunGate();
    const doc = fakeDoc();
    const stop = startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    stop();
    startRerunWatcher({ gate, currentKey: () => day, run, visibility: doc });
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("works without a document (no listener, timer still runs)", async () => {
    const run = vi.fn().mockResolvedValue(true);
    const gate = createRerunGate();
    startRerunWatcher({ gate, currentKey: () => day, run, visibility: null });
    await vi.advanceTimersByTimeAsync(0);
    day = "2026-12-02";
    await vi.advanceTimersByTimeAsync(RERUN_CHECK_MS);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
