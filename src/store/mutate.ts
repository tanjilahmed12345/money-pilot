/**
 * Optimistic-mutation engine for the Zustand store.
 *
 * `mutate(build)` applies a change to the store immediately, sends it to the server, and if the
 * server refuses it (or the network fails) undoes exactly that change and raises a toast:
 *   "Couldn't save — <action>. Retry?"   with a Retry button that re-runs the whole mutation.
 *
 * ## Ordering policy
 * Every mutation names the entity keys it touches (`slice:id`). Remote calls that share a key
 * run strictly one after another (a promise chain per key); calls on different keys run in
 * parallel. A bulk mutation (clear, import, reset, resetAll) names whole slices instead: it
 * waits for every pending call in those slices, and later calls in the slice wait for it.
 * Optimistic UI changes are still applied synchronously, in call order.
 *
 * ## Rollback policy ("a failure never undoes a newer change")
 * - Field updates (`cells`): each mutation records the value its fields had just before it ran.
 *   When it fails, a field is restored only if no newer mutation is stacked on that same field.
 *   If a newer one is, the failed mutation's "before" value is handed to it (so if the newer one
 *   fails too, the field returns to the last value the server really holds, not to the first
 *   failed value). Fields the newer change did not write are restored normally.
 * - Row-level changes (`rollback`): undoing an add removes the row; undoing a delete puts the
 *   row back where it was; a bulk replace puts back only rows nobody touched since.
 *   Rows added after a failed bulk op are kept.
 * - Dependents of a failed create (later edits or deletes of a row the server never saw) are
 *   skipped silently instead of firing doomed requests and extra toasts.
 * - Deltas (savings add/withdraw) roll back by applying the inverse delta to the current value,
 *   so they commute with newer changes.
 *
 * ## Retry
 * Retry calls `mutate(build)` again: a fresh snapshot, the optimistic change re-applied, a new
 * place in the per-key queue. A retried create that answers 409 is treated as success, because
 * the likeliest cause is that the first attempt did reach the server and only the reply was lost.
 *
 * Only transient failures (network, 429, 5xx) offer Retry. 400 / 404 / 409 / 401 are rolled
 * back with an explanatory message because repeating the same request cannot succeed.
 * Exception: a delete answered with 404 means the row is already gone, which is the state the
 * user asked for, so it counts as success (no rollback, no toast).
 */
import { errorStatus } from "@/lib/api-error";
import { emitToast } from "@/lib/toast-bus";

/** Marks "this field/key did not exist" in a cell's before-value. */
export const ABSENT = Symbol("absent");

/** One independently restorable value, e.g. `transactions:<id>#title` or `merchantMap#kfc`. */
export interface Cell {
  id: string;
  read(): unknown;
  write(value: unknown): void;
}

export interface RollbackContext {
  /** True if no mutation that started after this one has touched the row cell. */
  isLatestOnRow(rowCell: string): boolean;
}

export interface MutationSpec {
  /** Phrase for the toast: "add transaction" -> "Couldn't save — add transaction. Retry?" */
  action: string;
  /** Entity chain keys (`slice:id`). Calls sharing a key are serialised. */
  keys?: string[];
  /** Slices this mutation fully fences (bulk operations). */
  bulk?: string[];
  /** Field-level undo with newer-change protection. */
  cells?: Cell[];
  /** Row cells this mutation touches (feeds `isLatestOnRow`). */
  rows?: string[];
  /** Treat a 404 as success (deletes: the row is already gone). */
  notFoundIsSuccess?: boolean;
  /** Chain key of a row this mutation creates; its failure cancels later calls on that key. */
  creates?: string;
  /** Optimistic change; synchronous. */
  apply(): void;
  /** Row-level undo (runs after `cells` are restored). */
  rollback?(ctx: RollbackContext): void;
  /** The server call. Throw (reject) to signal failure. */
  remote(): Promise<unknown>;
  /** Called after a successful remote call. `idle(key)` is true if nothing else is pending on it. */
  onSuccess?(result: unknown, ctx: { idle(key: string): boolean }): void;
  /** Always runs last, whether the call succeeded, failed or was cancelled. */
  cleanup?(): void;
}

interface StackEntry {
  seq: number;
  before: unknown;
}

let seqCounter = 0;
let inflight = 0;
const active = new Set<Promise<void>>();
const tails = new Map<string, Promise<void>>();
const pending = new Map<string, number>();
const stacks = new Map<string, StackEntry[]>();
const touched = new Map<string, number>();
const failedCreates = new Map<string, number>();

const sliceOf = (key: string) => key.split(":")[0];
const barrierOf = (slice: string) => `${slice}:*`;

function messageFor(action: string, status: number | undefined): { message: string; retry: boolean } {
  switch (status) {
    case 409:
      return { message: `Couldn't save — ${action}. It already exists.`, retry: false };
    case 404:
      return {
        message: `Couldn't save — ${action}. It no longer exists. Refresh to see the latest data.`,
        retry: false,
      };
    case 400:
    case 413:
      return { message: `Couldn't save — ${action}. The server rejected the data.`, retry: false };
    case 401:
      return { message: `Couldn't save — ${action}. Your session has expired. Sign in again.`, retry: false };
    default:
      // network error, timeout, 429, 5xx
      return { message: `Couldn't save — ${action}. Retry?`, retry: true };
  }
}

function releaseIfIdle() {
  if (inflight === 0) {
    stacks.clear();
    touched.clear();
    failedCreates.clear();
  }
}

export function mutate(build: () => MutationSpec, attempt = 0): Promise<void> {
  // Snapshots live in `build`'s closure, so they are taken right here, before `apply`.
  const spec = build();
  const seq = ++seqCounter;
  const keys = [...new Set(spec.keys ?? [])];
  const bulk = [...new Set(spec.bulk ?? [])];
  const cells = spec.cells ?? [];

  if (spec.creates) failedCreates.delete(spec.creates);
  for (const cell of cells) {
    const stack = stacks.get(cell.id) ?? [];
    stack.push({ seq, before: cell.read() });
    stacks.set(cell.id, stack);
  }
  for (const row of spec.rows ?? []) touched.set(row, seq);

  spec.apply();

  // Work out what to wait for, then register as the new tail of our own keys.
  const waitKeys = new Set<string>();
  for (const k of keys) {
    waitKeys.add(k);
    waitKeys.add(barrierOf(sliceOf(k)));
  }
  for (const s of bulk) {
    waitKeys.add(barrierOf(s));
    for (const k of tails.keys()) if (k.startsWith(`${s}:`)) waitKeys.add(k);
  }
  const waits: Promise<void>[] = [];
  for (const k of waitKeys) {
    const t = tails.get(k);
    if (t) waits.push(t);
  }
  const ownKeys = [...keys, ...bulk.map(barrierOf)];
  for (const k of ownKeys) pending.set(k, (pending.get(k) ?? 0) + 1);
  inflight++;

  const task: Promise<void> = (async () => {
    await Promise.all(waits);

    const cancelled = keys.some((k) => {
      const failedAt = failedCreates.get(k);
      return failedAt !== undefined && failedAt < seq;
    });

    let failure: unknown;
    let failed = false;
    let result: unknown;
    if (cancelled) {
      failed = true;
    } else {
      try {
        result = await spec.remote();
      } catch (err) {
        failed = true;
        failure = err;
        // A retried create that hits 409 means the first attempt landed; the row exists.
        if (attempt > 0 && spec.creates && errorStatus(err) === 409) failed = false;
        if (spec.notFoundIsSuccess && errorStatus(err) === 404) failed = false;
      }
    }

    // Release this mutation's field stacks and pending counters.
    const finishCells = (restore: boolean) => {
      for (const cell of cells) {
        const stack = stacks.get(cell.id);
        if (!stack) continue;
        const idx = stack.findIndex((e) => e.seq === seq);
        if (idx === -1) continue;
        const entry = stack[idx];
        if (restore) {
          if (idx === stack.length - 1) cell.write(entry.before);
          else stack[idx + 1].before = entry.before;
        }
        stack.splice(idx, 1);
        if (stack.length === 0) stacks.delete(cell.id);
      }
    };
    for (const k of ownKeys) {
      const left = (pending.get(k) ?? 1) - 1;
      if (left <= 0) pending.delete(k);
      else pending.set(k, left);
    }

    if (!failed) {
      finishCells(false);
      spec.onSuccess?.(result, { idle: (key) => !pending.has(key) });
      return;
    }

    finishCells(true);
    // A cancelled call acted on a row the server never had; its optimistic effect (e.g. a
    // delete) is already the correct end state, so it is not undone.
    if (cancelled) return;
    spec.rollback?.({ isLatestOnRow: (row) => touched.get(row) === seq });
    if (spec.creates) failedCreates.set(spec.creates, seq);

    const status = errorStatus(failure);
    console.error("[mutate] write failed", { action: spec.action, status });
    const { message, retry } = messageFor(spec.action, status);
    emitToast({
      message,
      type: "error",
      duration: retry ? 10_000 : 6_000,
      action: retry ? { label: "Retry", onClick: () => void mutate(build, attempt + 1) } : undefined,
    });
  })().finally(() => {
    spec.cleanup?.();
    for (const k of ownKeys) if (tails.get(k) === task) tails.delete(k);
    active.delete(task);
    inflight--;
    releaseIfIdle();
  });

  for (const k of ownKeys) tails.set(k, task);
  active.add(task);
  return task;
}

/** Resolves when every queued mutation (including ones queued meanwhile) has settled. */
export async function flushMutations(): Promise<void> {
  while (active.size > 0) await Promise.all([...active]);
}

/** Test helper. */
export function resetMutationState(): void {
  tails.clear();
  pending.clear();
  stacks.clear();
  touched.clear();
  failedCreates.clear();
  active.clear();
  inflight = 0;
}
