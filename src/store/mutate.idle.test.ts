/**
 * T27: `onIdle` and the field-touch helpers of the mutate engine, driven directly with
 * hand-settled remote calls (no store).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushMutations,
  hasPendingCell,
  hasPendingMutation,
  mutate,
  mutationClock,
  onIdle,
  resetMutationState,
  touchedSince,
  type Cell,
} from "@/store/mutate";
import { resetToastBus } from "@/lib/toast-bus";

function defer() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = () => res({});
    reject = rej;
  });
  return { promise, resolve, reject };
}

const cell = (id: string, state: { v: string }): Cell => ({
  id,
  read: () => state.v,
  write: (v) => {
    state.v = v as string;
  },
});

const run = (key: string, remote: () => Promise<unknown>, extra: { cells?: Cell[]; apply?: () => void } = {}) =>
  mutate(() => ({ action: "test", keys: [key], rows: [key], apply: extra.apply ?? (() => {}), cells: extra.cells, remote }));

describe("onIdle", () => {
  beforeEach(() => {
    resetMutationState();
    resetToastBus();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs at once when the key is idle", () => {
    const cb = vi.fn();
    onIdle("things:a", cb);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("runs after the last mutation on the key succeeds, and only once", async () => {
    const d = defer();
    void run("things:a", () => d.promise);
    const cb = vi.fn();
    onIdle("things:a", cb);
    expect(cb).not.toHaveBeenCalled();
    d.resolve();
    await flushMutations();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(hasPendingMutation("things:a")).toBe(false);
    await run("things:a", () => Promise.resolve({}));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("also runs after a failure, once the rollback has run", async () => {
    const d = defer();
    const state = { v: "old" };
    void run("things:a", () => d.promise, {
      cells: [cell("things:a#f", state)],
      apply: () => {
        state.v = "new";
      },
    });
    let seen = "";
    onIdle("things:a", () => {
      seen = state.v;
    });
    d.reject(Object.assign(new Error("x"), { status: 500 }));
    await flushMutations();
    expect(seen).toBe("old");
  });

  it("waits for mutations queued behind the first one", async () => {
    const d1 = defer();
    const d2 = defer();
    void run("things:a", () => d1.promise);
    void run("things:a", () => d2.promise);
    const cb = vi.fn();
    onIdle("things:a", cb);
    d1.resolve();
    await d1.promise;
    await new Promise((r) => setTimeout(r, 0));
    expect(cb).not.toHaveBeenCalled();
    d2.resolve();
    await flushMutations();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("is not triggered by a mutation on another key", async () => {
    const d1 = defer();
    const d2 = defer();
    void run("things:a", () => d1.promise);
    void run("things:b", () => d2.promise);
    const cb = vi.fn();
    onIdle("things:a", cb);
    d2.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(cb).not.toHaveBeenCalled();
    d1.resolve();
    await flushMutations();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("a throwing callback is contained and later callbacks still run", async () => {
    const d = defer();
    void run("things:a", () => d.promise);
    const second = vi.fn();
    onIdle("things:a", () => {
      throw new Error("boom");
    });
    onIdle("things:a", second);
    d.resolve();
    await flushMutations();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("a bulk mutation fencing the slice counts as pending for every key in it", async () => {
    const d = defer();
    void mutate(() => ({ action: "bulk", bulk: ["things"], apply: () => {}, remote: () => d.promise }));
    const cb = vi.fn();
    onIdle("things:a", cb);
    expect(cb).not.toHaveBeenCalled();
    d.resolve();
    await flushMutations();
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("resetMutationState drops waiters", async () => {
    const d = defer();
    void run("things:a", () => d.promise);
    const cb = vi.fn();
    onIdle("things:a", cb);
    resetMutationState();
    d.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("field touch helpers", () => {
  beforeEach(() => {
    resetMutationState();
    resetToastBus();
  });

  it("hasPendingCell is true only while a mutation writing that field is queued or in flight", async () => {
    const d = defer();
    const state = { v: "a" };
    void run("things:a", () => d.promise, { cells: [cell("things:a#f", state)] });
    expect(hasPendingCell("things:a#f")).toBe(true);
    expect(hasPendingCell("things:a#g")).toBe(false);
    d.resolve();
    await flushMutations();
    expect(hasPendingCell("things:a#f")).toBe(false);
  });

  it("touchedSince sees a field written after the marker, also once idle, and not before it", async () => {
    const state = { v: "a" };
    await run("things:a", () => Promise.resolve({}), { cells: [cell("things:a#f", state)] });
    const marker = mutationClock();
    expect(touchedSince("things:a#f", marker)).toBe(false);
    await run("things:a", () => Promise.resolve({}), { cells: [cell("things:a#g", state)] });
    expect(touchedSince("things:a#f", marker)).toBe(false);
    await run("things:a", () => Promise.resolve({}), { cells: [cell("things:a#f", state)] });
    expect(touchedSince("things:a#f", marker)).toBe(true);
  });
});
