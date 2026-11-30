/**
 * T20 QA: REAL api layer + REAL store + stubbed fetch with fake timers. A request that hangs must
 * be aborted after 60 s (AbortSignal.timeout) and must not block the per-row queue forever.
 * AbortSignal.timeout uses an internal Node timer that vitest fake timers do not control, so it is
 * replaced with a signal driven by the (fake) setTimeout, and the requested delay is asserted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "@/store";
import { flushMutations, resetMutationState } from "@/store/mutate";
import { ApiError, api } from "@/lib/api";
import { resetToastBus, subscribeToasts, type ToastEvent } from "@/lib/toast-bus";
import { DEFAULT_CATEGORIES, DEFAULT_SETTINGS } from "@/lib/constants";

let toasts: ToastEvent[] = [];
let unsub: () => void;
let timeoutMs: number[] = [];
const fetchCalls: { url: string; body?: string }[] = [];
let behaviour: (n: number, signal: AbortSignal) => Promise<Response>;

beforeEach(() => {
  vi.useFakeTimers();
  resetMutationState(); resetToastBus(); toasts = []; timeoutMs = []; fetchCalls.length = 0;
  unsub = subscribeToasts((e) => toasts.push(e));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    timeoutMs.push(ms);
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return c.signal;
  });
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    fetchCalls.push({ url, body: init.body as string | undefined });
    return behaviour(fetchCalls.length, init.signal as AbortSignal);
  });
  useStore.setState({
    transactions: [{ id: "a", title: "T-a", amount: 10, type: "expense", category: "c", date: "2026-03-01", notes: "" }],
    categories: DEFAULT_CATEGORIES, settings: DEFAULT_SETTINGS,
  });
});
afterEach(() => { unsub(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const hang = (signal: AbortSignal) =>
  new Promise<Response>((_res, rej) => signal.addEventListener("abort", () => rej(signal.reason)));
const ok = () => Promise.resolve(new Response("{}", { status: 200 }));

describe("request timeout", () => {
  it("uses a 60 s timeout signal on every request", async () => {
    behaviour = () => ok();
    await api.transactions.update("a", { title: "x" });
    expect(timeoutMs).toEqual([60_000]);
  });

  it("a hung edit does not block the queue forever: aborted at 60 s, Retry toast, queued edit then runs", async () => {
    behaviour = (n, signal) => (n === 1 ? hang(signal) : ok());
    useStore.getState().updateTransaction("a", { title: "A" });
    useStore.getState().updateTransaction("a", { title: "B" });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fetchCalls).toHaveLength(1); // B still queued behind the hung A
    expect(toasts).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_500);
    await flushMutations();
    expect(fetchCalls).toHaveLength(2);
    expect(JSON.parse(fetchCalls[1].body!)).toEqual({ title: "B" });
    expect(useStore.getState().transactions[0].title).toBe("B");
    expect(toasts).toHaveLength(1);
    expect(toasts[0].action?.label).toBe("Retry");
  });

  it("a hung edit alone rolls back after the abort and offers Retry (retry succeeds)", async () => {
    behaviour = (n, signal) => (n === 1 ? hang(signal) : ok());
    useStore.getState().updateTransaction("a", { title: "A" });
    expect(useStore.getState().transactions[0].title).toBe("A");
    await vi.advanceTimersByTimeAsync(60_001);
    await flushMutations();
    expect(useStore.getState().transactions[0].title).toBe("T-a");
    toasts[0].action!.onClick();
    await vi.advanceTimersByTimeAsync(10);
    await flushMutations();
    expect(useStore.getState().transactions[0].title).toBe("A");
  });

  it("a hung request on one row does not delay another row", async () => {
    useStore.setState({
      transactions: [
        ...useStore.getState().transactions,
        { id: "b", title: "T-b", amount: 1, type: "expense", category: "c", date: "2026-03-01", notes: "" },
      ],
    });
    behaviour = (n, signal) => (n === 1 ? hang(signal) : ok());
    useStore.getState().updateTransaction("a", { title: "A" });
    useStore.getState().updateTransaction("b", { title: "B" });
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchCalls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(61_000);
    await flushMutations();
  });

  it("non-2xx responses surface as ApiError with the status, body error text kept", async () => {
    behaviour = () => Promise.resolve(new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }));
    const err = await api.transactions.update("a", { title: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(429);
    expect(err.message).toBe("Too many requests");
    behaviour = () => Promise.resolve(new Response("<html>", { status: 502 }));
    const err2 = await api.transactions.update("a", { title: "x" }).catch((e) => e);
    expect(err2.status).toBe(502);
  });

  it("429 through the real api layer shows Retry; 404 on delete is success", async () => {
    behaviour = () => Promise.resolve(new Response("{}", { status: 429 }));
    useStore.getState().updateTransaction("a", { title: "A" });
    await vi.advanceTimersByTimeAsync(10); await flushMutations();
    expect(toasts[0].action?.label).toBe("Retry");
    behaviour = () => Promise.resolve(new Response(JSON.stringify({ error: "Not found" }), { status: 404 }));
    useStore.getState().deleteTransaction("a");
    await vi.advanceTimersByTimeAsync(10); await flushMutations();
    expect(useStore.getState().transactions).toHaveLength(0);
    expect(toasts).toHaveLength(1);
  });
});
