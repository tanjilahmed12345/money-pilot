/**
 * Tiny event bus so code outside React (the Zustand store) can raise toasts.
 * ToastProvider subscribes on mount. Events emitted while nobody is subscribed (before the
 * provider mounts, or between remounts) are buffered and flushed to the first subscriber,
 * so a failed write is never silently dropped.
 */
export type ToastType = "success" | "error" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastEvent {
  message: string;
  type?: ToastType;
  action?: ToastAction;
  /** Auto-dismiss delay in ms. 0 = stay until dismissed. Defaults to 2700, or 0 when an action is present. */
  duration?: number;
}

type Listener = (event: ToastEvent) => void;

const MAX_BUFFERED = 20;
const listeners = new Set<Listener>();
let buffer: ToastEvent[] = [];

export function emitToast(event: ToastEvent): void {
  if (listeners.size === 0) {
    buffer.push(event);
    if (buffer.length > MAX_BUFFERED) buffer = buffer.slice(-MAX_BUFFERED);
    return;
  }
  for (const l of listeners) l(event);
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  if (buffer.length > 0) {
    const pending = buffer;
    buffer = [];
    for (const e of pending) listener(e);
  }
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper: drop listeners and buffered events. */
export function resetToastBus(): void {
  listeners.clear();
  buffer = [];
}
