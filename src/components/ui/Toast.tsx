"use client";

import { createContext, useContext, useState, useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { subscribeToasts, type ToastAction, type ToastEvent, type ToastType } from "@/lib/toast-bus";

interface Toast {
  id: string;
  message: string;
  type: ToastType;
  action?: ToastAction;
  /** ms before auto-dismiss */
  duration: number;
}

const DEFAULT_DURATION = 2700;
const ACTION_DURATION = 10_000;

interface ToastContextValue {
  toast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

const TOAST_COLORS: Record<ToastType, string> = {
  success: "var(--success)",
  error: "var(--destructive)",
  info: "var(--primary)",
};

const TOAST_ICONS: Record<ToastType, string> = {
  success: "✓",
  error: "✕",
  info: "ℹ",
};

function ToastItem({ toast, onRemove }: { toast: Toast; onRemove: (id: string) => void }) {
  const [exiting, setExiting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(null);

  useEffect(() => {
    timerRef.current = setTimeout(() => setExiting(true), toast.duration);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [toast.duration]);

  useEffect(() => {
    if (exiting) {
      const t = setTimeout(() => onRemove(toast.id), 300);
      return () => clearTimeout(t);
    }
  }, [exiting, toast.id, onRemove]);

  const color = TOAST_COLORS[toast.type];

  return (
    <div
      className={`flex items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] px-4 py-3 shadow-lg transition-all duration-300 ${
        exiting ? "opacity-0 translate-x-4" : "opacity-100 translate-x-0"
      }`}
      style={{ borderLeftWidth: 4, borderLeftColor: color }}
    >
      <span
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
        style={{ backgroundColor: color }}
      >
        {TOAST_ICONS[toast.type]}
      </span>
      <p className="text-sm text-[var(--card-foreground)] flex-1">{toast.message}</p>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick();
            setExiting(true);
          }}
          className="shrink-0 rounded-md px-2 py-1 text-sm font-medium text-[var(--primary)] hover:bg-[var(--muted)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => setExiting(true)}
        className="shrink-0 text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((event: ToastEvent) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const toast: Toast = {
      id,
      message: event.message,
      type: event.type ?? "success",
      action: event.action,
      duration: event.duration ?? (event.action ? ACTION_DURATION : DEFAULT_DURATION),
    };
    setToasts((prev) => [...prev, toast]);
  }, []);

  const toast = useCallback(
    (message: string, type: ToastType = "success") => push({ message, type }),
    [push]
  );

  // Toasts raised outside React (store write failures) arrive through the bus; events emitted
  // before this mounted are flushed on subscribe.
  useEffect(() => subscribeToasts(push), [push]);

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      {mounted &&
        createPortal(
          // One live region that exists before any toast is added, so screen readers announce
          // each new message (polite: it waits for the user to finish what they are hearing).
          <div
            role="status"
            aria-live="polite"
            aria-atomic="false"
            className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)]"
          >
            {toasts.map((t) => (
              <ToastItem key={t.id} toast={t} onRemove={removeToast} />
            ))}
          </div>,
          document.body
        )}
    </ToastContext.Provider>
  );
}
