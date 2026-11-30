/**
 * M3: AbortSignal.timeout is missing on older Safari/iOS (< 16) and some Android WebViews.
 * request() must fall back to AbortController + setTimeout and clear the timer when done.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "@/lib/api";

const original = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");
let signals: AbortSignal[] = [];

function removeNativeTimeout() {
  Object.defineProperty(AbortSignal, "timeout", { value: undefined, configurable: true, writable: true });
}

beforeEach(() => {
  vi.useFakeTimers();
  signals = [];
});
afterEach(() => {
  if (original) Object.defineProperty(AbortSignal, "timeout", original);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const hang = (signal: AbortSignal) =>
  new Promise<Response>((_res, rej) => signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));

describe("request timeout without AbortSignal.timeout", () => {
  it("aborts a hung request after 60 s via the fallback", async () => {
    removeNativeTimeout();
    vi.stubGlobal("fetch", (_u: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return hang(init.signal as AbortSignal);
    });
    const p = api.transactions.update("a", { title: "x" }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(signals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(signals[0].aborted).toBe(true);
    expect(((await p) as Error).name).toBe("AbortError");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer after a successful response (no timer outlives the request)", async () => {
    removeNativeTimeout();
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}", { status: 200 })));
    await api.transactions.update("a", { title: "x" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer after an error response, which still surfaces as ApiError", async () => {
    removeNativeTimeout();
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ error: "nope" }), { status: 409 })));
    const err = await api.transactions.update("a", { title: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(409);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears the timer when fetch itself rejects (offline)", async () => {
    removeNativeTimeout();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(api.transactions.update("a", { title: "x" })).rejects.toThrow("Failed to fetch");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the native AbortSignal.timeout when it exists", async () => {
    const spy = vi.fn(() => new AbortController().signal);
    Object.defineProperty(AbortSignal, "timeout", { value: spy, configurable: true, writable: true });
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("{}", { status: 200 })));
    await api.transactions.update("a", { title: "x" });
    expect(spy).toHaveBeenCalledWith(60_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
