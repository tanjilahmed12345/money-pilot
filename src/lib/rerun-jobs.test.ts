import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_APPLY_ROUNDS,
  runEnsureSnapshot,
  runRecurringApply,
  type RecurringRunDeps,
  type SnapshotEnsureDeps,
} from "./rerun-jobs";
import { createRerunGate, startRerunWatcher } from "./rerun-watcher";
import type { RecurringApplyResult } from "@/lib/api";
import type { NetWorthSnapshot, Transaction } from "@/types";

const txn = (title: string): Transaction =>
  ({ id: title, title, amount: 1, type: "expense", category: "c", date: "2026-12-01", notes: "" }) as Transaction;

const reply = (over: Partial<RecurringApplyResult> = {}): RecurringApplyResult => ({
  transactions: [],
  recurring: [],
  applied: 0,
  truncated: [],
  skipped: [],
  ...over,
});

function recurringDeps(apply: RecurringRunDeps["apply"], over: Partial<RecurringRunDeps> = {}) {
  const merged: RecurringApplyResult[] = [];
  const notify = vi.fn();
  const deps: RecurringRunDeps = {
    nothingToApply: () => false,
    today: () => "2026-12-01",
    apply,
    merge: (r) => merged.push(r),
    notify,
    ...over,
  };
  return { deps, merged, notify };
}

describe("runRecurringApply", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips (no penalty) without a request when there is nothing to apply (no items, or all paused)", async () => {
    const apply = vi.fn();
    const { deps, notify } = recurringDeps(apply, { nothingToApply: () => true });
    expect(await runRecurringApply(deps)).toBe("skip");
    expect(apply).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("one clean round is finished; sends the local date and merges the reply", async () => {
    const apply = vi.fn().mockResolvedValue(reply());
    const { deps, merged, notify } = recurringDeps(apply, { today: () => "2026-12-02" });
    expect(await runRecurringApply(deps)).toBe("done");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ today: "2026-12-02" });
    expect(merged).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled(); // nothing created, no toast
  });

  it("keeps going while items are truncated, then finishes", async () => {
    const apply = vi
      .fn()
      .mockResolvedValueOnce(reply({ applied: 24, truncated: ["r1"], transactions: [txn("Rent")] }))
      .mockResolvedValueOnce(reply({ applied: 24, truncated: ["r1"], transactions: [txn("Rent")] }))
      .mockResolvedValueOnce(reply({ applied: 6, transactions: [txn("Rent")] }));
    const { deps, merged, notify } = recurringDeps(apply);
    expect(await runRecurringApply(deps)).toBe("done");
    expect(apply).toHaveBeenCalledTimes(3);
    expect(merged).toHaveLength(3);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(54, "Rent");
  });

  it("stops at the round cap and skips (more is due, nothing failed), still notifying what was created", async () => {
    const apply = vi.fn().mockResolvedValue(reply({ applied: 24, truncated: ["r1"], transactions: [txn("Gym")] }));
    const { deps, notify } = recurringDeps(apply);
    expect(await runRecurringApply(deps)).toBe("skip");
    expect(apply).toHaveBeenCalledTimes(MAX_APPLY_ROUNDS);
    expect(notify).toHaveBeenCalledWith(24 * MAX_APPLY_ROUNDS, "Gym");
  });

  it("honours a custom maxRounds", async () => {
    const apply = vi.fn().mockResolvedValue(reply({ truncated: ["r1"] }));
    const { deps } = recurringDeps(apply, { maxRounds: 2 });
    expect(await runRecurringApply(deps)).toBe("skip");
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("uses the title of the first created transaction, from the first round that created any", async () => {
    const apply = vi
      .fn()
      .mockResolvedValueOnce(reply({ applied: 0, truncated: ["r1"], transactions: [txn("Not created")] }))
      .mockResolvedValueOnce(reply({ applied: 2, truncated: ["r1"], transactions: [txn("First"), txn("Second")] }))
      .mockResolvedValueOnce(reply({ applied: 1, transactions: [txn("Third")] }));
    const { deps, notify } = recurringDeps(apply);
    await runRecurringApply(deps);
    expect(notify).toHaveBeenCalledWith(3, "First");
  });

  it("falls back to an empty title when the reply has no transactions", async () => {
    const apply = vi.fn().mockResolvedValue(reply({ applied: 1, transactions: [] }));
    const { deps, notify } = recurringDeps(apply);
    await runRecurringApply(deps);
    expect(notify).toHaveBeenCalledWith(1, "");
  });

  it("an error in a later round is a failure, keeps the merged work and still notifies once", async () => {
    const apply = vi
      .fn()
      .mockResolvedValueOnce(reply({ applied: 24, truncated: ["r1"], transactions: [txn("Rent")] }))
      .mockRejectedValueOnce(new Error("network down"));
    const { deps, merged, notify } = recurringDeps(apply);
    expect(await runRecurringApply(deps)).toBe("fail");
    expect(merged).toHaveLength(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(24, "Rent");
    expect(console.error).toHaveBeenCalledWith("[applyRecurring] Failed:", "network down");
  });

  it("an error in the first round is a failure with no notification", async () => {
    const apply = vi.fn().mockRejectedValue(new Error("500"));
    const { deps, merged, notify } = recurringDeps(apply);
    expect(await runRecurringApply(deps)).toBe("fail");
    expect(merged).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a non-Error rejection is logged as is", async () => {
    const apply = vi.fn().mockRejectedValue("nope");
    const { deps } = recurringDeps(apply);
    await runRecurringApply(deps);
    expect(console.error).toHaveBeenCalledWith("[applyRecurring] Failed:", "nope");
  });

  it("a throwing merge ends the run as a failure instead of escaping", async () => {
    const apply = vi.fn().mockResolvedValue(reply({ applied: 1, transactions: [txn("Rent")] }));
    const { deps, notify } = recurringDeps(apply, {
      merge: () => {
        throw new Error("store broke");
      },
    });
    expect(await runRecurringApply(deps)).toBe("fail");
    expect(notify).not.toHaveBeenCalled();
  });

  it("skipped items do not loop or block 'finished', and only a count is logged", async () => {
    const apply = vi.fn().mockResolvedValue(reply({ skipped: ["secret-item-id"] }));
    const { deps } = recurringDeps(apply);
    expect(await runRecurringApply(deps)).toBe("done");
    expect(apply).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith("[applyRecurring] items skipped by the server:", 1);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("secret-item-id");
  });

  it("tolerates an older server reply without `skipped`", async () => {
    const old = { ...reply() } as Partial<RecurringApplyResult>;
    delete old.skipped;
    const apply = vi.fn().mockResolvedValue(old);
    const { deps } = recurringDeps(apply);
    expect(await runRecurringApply(deps)).toBe("done");
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("reads the date again every round (midnight passing mid-run)", async () => {
    const dates = ["2026-12-01", "2026-12-02"];
    const apply = vi
      .fn()
      .mockResolvedValueOnce(reply({ truncated: ["r1"] }))
      .mockResolvedValueOnce(reply());
    const { deps } = recurringDeps(apply, { today: () => dates.shift() as string });
    await runRecurringApply(deps);
    expect(apply.mock.calls.map((c) => c[0].today)).toEqual(["2026-12-01", "2026-12-02"]);
  });
});

const snap = (month: string): NetWorthSnapshot => ({ month }) as NetWorthSnapshot;

function snapshotDeps(
  state: ReturnType<SnapshotEnsureDeps["state"]>,
  ensure: SnapshotEnsureDeps["ensure"] = vi.fn().mockResolvedValue({ created: true, snapshot: snap("2026-12") })
) {
  const merge = vi.fn();
  return { deps: { state: () => state, ensure, merge } satisfies SnapshotEnsureDeps, merge, ensure };
}

describe("runEnsureSnapshot", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips without a request when there are no assets and no liabilities", async () => {
    const { deps, ensure, merge } = snapshotDeps({ assets: [], liabilities: [], netWorthSnapshots: [] });
    expect(await runEnsureSnapshot("2026-12", deps)).toBe("skip");
    expect(ensure).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();
  });

  it("done without a request when the month already has a snapshot", async () => {
    const { deps, ensure } = snapshotDeps({ assets: [{}], liabilities: [], netWorthSnapshots: [snap("2026-12")] });
    expect(await runEnsureSnapshot("2026-12", deps)).toBe("done");
    expect(ensure).not.toHaveBeenCalled();
  });

  it("a snapshot for another month does not count", async () => {
    const { deps, ensure } = snapshotDeps({ assets: [{}], liabilities: [], netWorthSnapshots: [snap("2026-11")] });
    expect(await runEnsureSnapshot("2026-12", deps)).toBe("done");
    expect(ensure).toHaveBeenCalledWith("2026-12");
  });

  it("liabilities alone are enough to ask; the returned snapshot is merged", async () => {
    const { deps, ensure, merge } = snapshotDeps({ assets: [], liabilities: [{}], netWorthSnapshots: [] });
    expect(await runEnsureSnapshot("2026-12", deps)).toBe("done");
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(merge).toHaveBeenCalledWith(snap("2026-12"));
  });

  it("a null snapshot (the server already had one) is done without a merge", async () => {
    const ensure = vi.fn().mockResolvedValue({ created: false, snapshot: null });
    const { deps, merge } = snapshotDeps({ assets: [{}], liabilities: [], netWorthSnapshots: [] }, ensure);
    expect(await runEnsureSnapshot("2026-12", deps)).toBe("done");
    expect(merge).not.toHaveBeenCalled();
  });

  it("a failure is logged and is a fail outcome", async () => {
    const ensure = vi.fn().mockRejectedValue(new Error("offline"));
    const { deps, merge } = snapshotDeps({ assets: [{}], liabilities: [], netWorthSnapshots: [] }, ensure);
    expect(await runEnsureSnapshot("2026-12", deps)).toBe("fail");
    expect(merge).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith("[ensureNetWorthSnapshot] Failed:", "offline");
  });
});

describe("jobs inside the watcher (backoff on failure)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("a failing apply is retried after 1 m, then 2 m, and a finished run stops the retries", async () => {
    const apply = vi
      .fn()
      .mockRejectedValueOnce(new Error("down"))
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(reply());
    const { deps } = recurringDeps(apply);
    const gate = createRerunGate();
    startRerunWatcher({ gate, currentKey: () => "2026-12-01", run: () => runRecurringApply(deps), visibility: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(apply).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(apply).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(apply).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(apply).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(apply).toHaveBeenCalledTimes(3);
    expect(gate.last).toBe("2026-12-01");
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(apply).toHaveBeenCalledTimes(3);
  });

  it("nothing to apply yet is a skip, so the first item added is picked up within a minute (no 10 minute wait)", async () => {
    let items = 0;
    const apply = vi.fn().mockResolvedValue(reply());
    const { deps } = recurringDeps(apply, { nothingToApply: () => items === 0 });
    const gate = createRerunGate();
    startRerunWatcher({ gate, currentKey: () => "2026-12-01", run: () => runRecurringApply(deps), visibility: null });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(apply).not.toHaveBeenCalled();
    expect(gate.failures).toBe(0);
    items = 1; // the user adds their first recurring item
    await vi.advanceTimersByTimeAsync(60_000);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(gate.last).toBe("2026-12-01");
  });

  it("an empty net-worth state is a skip: the first asset is picked up within a minute", async () => {
    const state = { assets: [] as unknown[], liabilities: [] as unknown[], netWorthSnapshots: [] as { month: string }[] };
    const ensure = vi.fn().mockResolvedValue({ created: true, snapshot: snap("2026-12") });
    const gate = createRerunGate();
    startRerunWatcher({
      gate,
      currentKey: () => "2026-12",
      run: (m) => runEnsureSnapshot(m, { state: () => state, ensure, merge: vi.fn() }),
      visibility: null,
    });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ensure).not.toHaveBeenCalled();
    expect(gate.failures).toBe(0);
    state.assets.push({});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ensure).toHaveBeenCalledWith("2026-12");
    expect(gate.last).toBe("2026-12");
  });
});
