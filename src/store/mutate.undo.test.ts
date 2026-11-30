/**
 * T39: the "restore queued" rule (suppress a failed delete's toast, skip its Retry) applies ONLY to
 * mutations marked `deletes: true`. An edit or an earlier failing restore on the same row key must
 * still report its failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushMutations, mutate, resetMutationState } from "@/store/mutate";
import { ApiError } from "@/lib/api-error";
import { resetToastBus, subscribeToasts, type ToastEvent } from "@/lib/toast-bus";

const rk = "transactions:1";
let toasts: ToastEvent[] = [];
let unsubscribe: () => void;

function deferred() {
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((_, rej) => {
    reject = rej;
  });
  return { promise, reject };
}

beforeEach(() => {
  resetMutationState();
  resetToastBus();
  toasts = [];
  unsubscribe = subscribeToasts((e) => toasts.push(e));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
});

const errors = () => toasts.filter((t) => t.type === "error").map((t) => t.message);

const del = (remote: () => Promise<unknown>, deletes = true) =>
  mutate(() => ({ action: "delete transaction", keys: [rk], rows: [rk], deletes, apply: () => {}, remote }));
const restore = (remote: () => Promise<unknown>) =>
  mutate(() => ({
    action: "restore transaction", keys: [rk], rows: [rk], creates: rk, restores: rk, apply: () => {}, remote,
  }));

describe("restore-queued suppression is limited to deletes", () => {
  it("(A) an in-flight edit that fails after delete + Undo still reverts WITH a toast", async () => {
    const edit = deferred();
    let value = 1;
    void mutate(() => ({
      action: "update transaction",
      keys: [rk],
      rows: [rk],
      cells: [{ id: `${rk}#title`, read: () => value, write: (v) => (value = v as number) }],
      apply: () => {
        value = 2;
      },
      remote: () => edit.promise,
    }));
    void del(async () => {});
    void restore(async () => {});
    edit.reject(new ApiError(500));
    await flushMutations();
    expect(value).toBe(1);
    expect(errors()).toEqual(["Couldn't save — update transaction. Retry?"]);
  });

  it("(B) a failing restore is reported even when a delete and a second Undo follow it", async () => {
    const first = deferred();
    void restore(() => first.promise);
    void del(async () => {});
    void restore(async () => {});
    first.reject(new ApiError(500));
    await flushMutations();
    expect(errors()).toEqual(["Couldn't save — restore transaction. Retry?"]);
  });

  it("an unmarked delete (deletes not set) that fails after a restore is reported and retryable", async () => {
    const failing = deferred();
    void del(() => failing.promise, false);
    void restore(async () => {});
    failing.reject(new ApiError(500));
    await flushMutations();
    expect(errors()).toEqual(["Couldn't save — delete transaction. Retry?"]);
  });

  it("a marked delete that fails after a restore is silent, and its stale Retry is skipped", async () => {
    // Fail first (toast with Retry), then queue the restore, then click Retry.
    const remote = vi.fn().mockRejectedValue(new ApiError(500));
    await del(remote);
    const failure = toasts.find((t) => t.type === "error");
    expect(failure?.action?.label).toBe("Retry");
    await restore(async () => {});
    failure?.action?.onClick();
    await flushMutations();
    expect(remote).toHaveBeenCalledTimes(1);
    expect(toasts.filter((t) => t.type === "info").map((t) => t.message)).toEqual(["Newer changes were kept."]);

    toasts = [];
    const inflight = deferred();
    void del(() => inflight.promise);
    void restore(async () => {});
    inflight.reject(new ApiError(500));
    await flushMutations();
    expect(errors()).toEqual([]);
  });
});
