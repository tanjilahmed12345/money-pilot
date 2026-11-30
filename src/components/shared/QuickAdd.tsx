"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Drawer } from "@/components/ui/Drawer";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { isQuickAddShortcut } from "@/lib/nav";

interface QuickAddContextValue {
  /** Open the add-transaction drawer. Safe to call when it is already open. */
  openQuickAdd: () => void;
  closeQuickAdd: () => void;
}

const QuickAddContext = createContext<QuickAddContextValue | null>(null);

export function useQuickAdd(): QuickAddContextValue {
  const ctx = useContext(QuickAddContext);
  if (!ctx) throw new Error("useQuickAdd must be used inside <QuickAddProvider>");
  return ctx;
}

// Any modal dialog that is currently open (open Drawers and Modals are aria-modal; closed Drawers are inert).
const OPEN_MODAL_SELECTOR = '[role="dialog"][aria-modal="true"]:not([inert]):not([aria-hidden="true"])';

/**
 * Owns the single, app-wide "Add Transaction" drawer so the bottom-nav "+", the header button, the "n"
 * shortcut, `?new=1` and the dashboard get-started card all open the same form. Mount it inside the
 * ToastProvider (the form reports results with toasts).
 */
export function QuickAddProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  // Bumped on every open so the form starts blank. It stays mounted while the drawer slides out.
  const [formKey, setFormKey] = useState(0);

  const openRef = useRef(false);

  const openQuickAdd = useCallback(() => {
    if (openRef.current) return;
    openRef.current = true;
    setFormKey((k) => k + 1);
    setOpen(true);
  }, []);
  const closeQuickAdd = useCallback(() => {
    openRef.current = false;
    setOpen(false);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (!isQuickAddShortcut({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, repeat: e.repeat, isComposing: e.isComposing, defaultPrevented: e.defaultPrevented, target })) return;
      // Do not stack the form on top of another dialog (the nav slide-over, the form itself, a confirm).
      if (document.querySelector(OPEN_MODAL_SELECTOR)) return;
      e.preventDefault();
      openQuickAdd();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [openQuickAdd]);

  const value = useMemo(() => ({ openQuickAdd, closeQuickAdd }), [openQuickAdd, closeQuickAdd]);

  return (
    <QuickAddContext.Provider value={value}>
      {children}
      <Drawer open={open} onClose={closeQuickAdd} title="Add Transaction">
        {formKey > 0 && <TransactionForm key={formKey} onClose={closeQuickAdd} />}
      </Drawer>
    </QuickAddContext.Provider>
  );
}
