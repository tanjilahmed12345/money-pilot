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
 * user asked for, so it counts as success (no rollback, no toast), unless the spec opts out.
 * Non-idempotent writes (`idempotent: false`, i.e. savings deltas) offer Retry only after a 429
 * or 5xx. After a network error or timeout the server may have applied the change, so a blind
 * re-send could double it; the message says to check instead.
 * A Retry click is skipped (with "Newer changes were kept.") when a newer mutation touched the
 * same field since the failed one, or when an Undo (a restore of the same row) was queued after a
 * failed delete, so Retry can never overwrite newer work.
 *
 * ## Delete, then Undo
 * A mutation that re-creates a deleted row names it in `restores`; a single-row delete says so
 * with `deletes: true`. If such a delete fails after a restore of the same key was queued, the
 * row is already back on screen, so the delete's "Couldn't save — delete … Retry?" toast is not
 * shown (the failure is still logged) and its Retry is skipped. Only `deletes: true` mutations get
 * this: a failing edit or an earlier failing restore on the same row still reports normally.
 *
 * ## Robustness
 * Hooks (`onSuccess`, `rollback`, `cleanup`) run inside try/catch and chain waits swallow
 * rejections, so a throwing hook can never leave a key's queue stuck.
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
  /** False if re-sending after an ambiguous failure could apply the change twice. Default true. */
  idempotent?: boolean;
  /**
   * Chain key(s) of the row(s) this mutation creates; its failure cancels later calls on those
   * keys. More than one for an atomic write that creates several rows (lend/borrow + its pair).
   */
  creates?: string | string[];
  /** True for a single-row delete: lets a later restore (Undo) of its row supersede its failure. */
  deletes?: boolean;
  /**
   * Row key(s) this mutation re-creates after a delete (Undo). A `deletes: true` mutation on the
   * same key that started earlier no longer reports its failure, and its Retry is skipped.
   */
  restores?: string | string[];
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
/** Last mutation seq that touched a row or cell. Kept after idle (Retry checks it); capped. */
const lastTouch = new Map<string, number>();
const MAX_TOUCH_ENTRIES = 20_000;
/** Row key -> seq of the latest restore (Undo) queued for it. Kept after idle like `lastTouch`. */
const restoredAt = new Map<string, number>();
/** One-shot callbacks waiting for an entity key to have nothing queued or in flight. */
const idleWaiters = new Map<string, (() => void)[]>();
/** Rows deleted optimistically and not yet confirmed; lets late edits and rollbacks find them. */
export const tombstones = new Map<string, { row: Record<string, unknown> }>();

function noteTouch(key: string, seq: number) {
  lastTouch.delete(key);
  lastTouch.set(key, seq);
  if (lastTouch.size > MAX_TOUCH_ENTRIES) {
    const oldest = lastTouch.keys().next().value;
    if (oldest !== undefined) lastTouch.delete(oldest);
  }
}

function noteRestore(key: string, seq: number) {
  restoredAt.delete(key);
  restoredAt.set(key, seq);
  if (restoredAt.size > MAX_TOUCH_ENTRIES) {
    const oldest = restoredAt.keys().next().value;
    if (oldest !== undefined) restoredAt.delete(oldest);
  }
}

/** True if a restore of one of `keys` was queued after mutation `seq` started. */
const restoredSince = (keys: readonly string[], seq: number) =>
  keys.some((k) => (restoredAt.get(k) ?? 0) > seq);

/**
 * Server-assigned ids that differ from the client-generated ones (budgets: the server keeps the
 * first id when two tabs create the same category+month). Later calls on the local id resolve
 * through this map. Never cleared on idle: a row may keep its local id in state.
 */
const idAliases = new Map<string, string>();
export const setIdAlias = (localId: string, serverId: string) => void idAliases.set(localId, serverId);
export const resolveId = (id: string) => idAliases.get(id) ?? id;

/** Run a hook; a throw is logged (without data) and never escapes into the queue. */
function safely(label: string, fn: (() => void) | undefined) {
  if (!fn) return;
  try {
    fn();
  } catch (err) {
    console.error(`[mutate] ${label} threw`, err instanceof Error ? err.name : typeof err);
  }
}

const sliceOf = (key: string) => key.split(":")[0];
const barrierOf = (slice: string) => `${slice}:*`;

function messageFor(
  action: string,
  status: number | undefined,
  idempotent: boolean
): { message: string; retry: boolean } {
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
  }
  if (idempotent) {
    // network error, timeout, 429, 5xx
    return { message: `Couldn't save — ${action}. Retry?`, retry: true };
  }
  if (status !== undefined && (status === 429 || status >= 500)) {
    return { message: `Couldn't save — ${action}. Retry?`, retry: true };
  }
  return {
    message: `Couldn't save — ${action}. It may or may not have gone through; refresh to check before trying again.`,
    retry: false,
  };
}

function releaseIfIdle() {
  if (inflight === 0) {
    stacks.clear();
    touched.clear();
    failedCreates.clear();
    tombstones.clear();
  }
}

/** Run the callbacks of every key that has gone idle (nothing queued or in flight on it). */
function notifyIdle() {
  if (idleWaiters.size === 0) return;
  for (const [key, callbacks] of [...idleWaiters]) {
    if (hasPendingMutation(key)) continue;
    idleWaiters.delete(key);
    for (const cb of callbacks) safely("onIdle", cb);
  }
}

export function mutate(build: () => MutationSpec, attempt = 0): Promise<void> {
  // Snapshots live in `build`'s closure, so they are taken right here, before `apply`.
  const spec = build();
  const seq = ++seqCounter;
  const keys = [...new Set(spec.keys ?? [])];
  const bulk = [...new Set(spec.bulk ?? [])];
  const cells = spec.cells ?? [];

  const creates = spec.creates === undefined ? [] : [spec.creates].flat();
  for (const k of creates) failedCreates.delete(k);
  for (const cell of cells) {
    const stack = stacks.get(cell.id) ?? [];
    stack.push({ seq, before: cell.read() });
    stacks.set(cell.id, stack);
  }
  const touchKeys = [...(spec.rows ?? []), ...cells.map((c) => c.id)];
  for (const row of spec.rows ?? []) touched.set(row, seq);
  for (const k of touchKeys) noteTouch(k, seq);
  for (const k of [spec.restores ?? []].flat()) noteRestore(k, seq);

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
    await Promise.all(waits.map((w) => w.catch(() => undefined)));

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
        if (attempt > 0 && creates.length > 0 && errorStatus(err) === 409) failed = false;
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
      safely("onSuccess", () => spec.onSuccess?.(result, { idle: (key) => !pending.has(key) }));
      return;
    }

    finishCells(true);
    // A cancelled call acted on a row the server never had; its optimistic effect (e.g. a
    // delete) is already the correct end state, so it is not undone.
    if (cancelled) return;
    safely("rollback", () => spec.rollback?.({ isLatestOnRow: (row) => touched.get(row) === seq }));
    for (const k of creates) failedCreates.set(k, seq);

    const status = errorStatus(failure);
    console.error("[mutate] write failed", { action: spec.action, status });
    // The user pressed Undo on this delete: the row is back, so there is nothing left to report.
    if (spec.deletes && restoredSince(keys, seq)) return;
    const { message, retry } = messageFor(spec.action, status, spec.idempotent !== false);
    const retryNow = () => {
      // Undo was pressed after this (delete) failed: re-sending it would delete the restored row.
      if (spec.deletes && restoredSince(keys, seq)) {
        emitToast({ message: "Newer changes were kept.", type: "info" });
        return;
      }
      // Field updates: never re-apply over something newer.
      if (cells.length > 0 && touchKeys.some((k) => (lastTouch.get(k) ?? 0) > seq)) {
        emitToast({ message: "Newer changes were kept.", type: "info" });
        return;
      }
      void mutate(build, attempt + 1);
    };
    let retried = false;
    const retryOnce = () => {
      if (retried) return;
      retried = true;
      retryNow();
    };
    emitToast({
      message,
      type: "error",
      // 0 = stays until dismissed. A message with a button must not vanish while it is being read.
      duration: retry ? 0 : 8_000,
      action: retry ? { label: "Retry", onClick: retryOnce } : undefined,
    });
  })().finally(() => {
    safely("cleanup", spec.cleanup?.bind(spec));
    for (const k of ownKeys) if (tails.get(k) === task) tails.delete(k);
    active.delete(task);
    inflight--;
    releaseIfIdle();
    notifyIdle();
  });

  for (const k of ownKeys) tails.set(k, task);
  active.add(task);
  return task;
}

/**
 * True while a mutation on entity key `key` (`slice:id`) is queued or in flight, or a bulk
 * mutation fencing that key's whole slice is. Server replies that arrive meanwhile (recurring
 * apply) use this to avoid overwriting a local change the server has not seen yet.
 */
export function hasPendingMutation(key: string): boolean {
  return pending.has(key) || pending.has(barrierOf(sliceOf(key)));
}

/**
 * Run `cb` once when entity key `key` (`slice:id`) has no queued or in-flight mutation left
 * (after the last one succeeded or rolled back). Runs at once if the key is idle already. The
 * callback must re-check what it needs: another mutation may have been queued meanwhile
 * (the callback then waits for that one too, because idleness is re-tested each time).
 */
export function onIdle(key: string, cb: () => void): void {
  if (!hasPendingMutation(key)) {
    safely("onIdle", cb);
    return;
  }
  const list = idleWaiters.get(key) ?? [];
  list.push(cb);
  idleWaiters.set(key, list);
}

/** Highest mutation sequence number handed out so far; a marker for `touchedSince`. */
export const mutationClock = (): number => seqCounter;

/** True if a queued or in-flight mutation writes the field cell `cellId` (`slice:id#field`). */
export const hasPendingCell = (cellId: string): boolean => stacks.has(cellId);

/** True if a mutation that started after `seq` (a `mutationClock()` value) wrote field cell `cellId`. */
export const touchedSince = (cellId: string, seq: number): boolean => (lastTouch.get(cellId) ?? 0) > seq;

/** Resolves when every queued mutation (including ones queued meanwhile) has settled. */
export async function flushMutations(): Promise<void> {
  while (active.size > 0) await Promise.all([...active]);
}

const resetHooks: (() => void)[] = [];
/** Register state kept outside this module that must be cleared together with `resetMutationState`. */
export function onMutationStateReset(cb: () => void): void {
  resetHooks.push(cb);
}

/** Test helper. */
export function resetMutationState(): void {
  for (const cb of resetHooks) safely("reset hook", cb);
  tails.clear();
  pending.clear();
  stacks.clear();
  touched.clear();
  failedCreates.clear();
  lastTouch.clear();
  restoredAt.clear();
  tombstones.clear();
  idAliases.clear();
  idleWaiters.clear();
  active.clear();
  inflight = 0;
}
