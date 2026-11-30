"use client";

import { useId, useRef } from "react";
import { cn } from "@/utils";
import { useDialogA11y } from "./useDialogA11y";

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  className?: string;
}

export function Drawer({ open, onClose, title, children, className }: DrawerProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useDialogA11y(open, onClose, dialogRef);

  return (
    <>
      {/* Overlay */}
      <div
        ref={overlayRef}
        aria-hidden="true"
        className={cn(
          "fixed inset-0 z-50 bg-black/50 transition-opacity duration-300 motion-reduce:transition-none",
          open ? "opacity-100" : "opacity-0 pointer-events-none"
        )}
        onClick={(e) => {
          if (e.target === overlayRef.current) onClose();
        }}
      />
      {/* Drawer panel. Closed: inert + aria-hidden + visibility:hidden keep it out of the tab order and
          the accessibility tree (visibility flips after the slide-out transition finishes). */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-hidden={open ? undefined : true}
        inert={!open}
        tabIndex={-1}
        className={cn(
          "fixed top-0 right-0 z-50 h-full w-full max-w-lg bg-[var(--card)] shadow-2xl outline-none motion-reduce:[transition:none]",
          // Tailwind 4 translates via the `translate` property, so that is what is transitioned.
          // Opening: visible at once (a hidden element cannot take focus). Closing: stay visible
          // until the slide-out finishes (visibility delayed by 300ms), then become hidden.
          open
            ? "translate-x-0 visible [transition:translate_300ms_ease-in-out,visibility_0s]"
            : "translate-x-full invisible [transition:translate_300ms_ease-in-out,visibility_0s_linear_300ms]",
          className
        )}
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-6 py-3">
            <h2 id={titleId} className="text-lg font-semibold text-[var(--card-foreground)]">{title}</h2>
            <button
              type="button"
              data-dialog-close
              onClick={onClose}
              aria-label="Close"
              className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
            >
              <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-6 py-4">
            {children}
          </div>
        </div>
      </div>
    </>
  );
}
