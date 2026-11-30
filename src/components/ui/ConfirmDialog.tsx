"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Modal } from "./Modal";
import { Button } from "./Button";
import { Input } from "./Input";
import { confirmTextMatches } from "./confirm-utils";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** What will happen and whether it can be undone. */
  description: ReactNode;
  /** Label of the destructive button, e.g. "Delete" or "Reset everything". */
  confirmLabel: string;
  cancelLabel?: string;
  /** Runs when the user confirms. The parent closes the dialog (set `open` to false). */
  onConfirm: () => void;
  /** Cancel button, Escape, the close button and a click on the backdrop. */
  onCancel: () => void;
  /** When set, the confirm button stays disabled until the user types exactly this text. */
  requireText?: string;
  /** Extra controls between the description and the buttons (e.g. a target picker). */
  children?: ReactNode;
  /** Hide the confirm button entirely: an informational block that only offers Cancel. */
  hideConfirm?: boolean;
}

/**
 * Confirmation for destructive or bulk actions. Safe defaults: focus starts on Cancel (even when a
 * typed confirmation is shown), Enter never confirms (there is no <form>, and Enter in the typed
 * field is swallowed), and the confirm button is the only red, labelled with the action.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  onConfirm,
  onCancel,
  requireText,
  children,
  hideConfirm = false,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const descId = useId();

  // Modal's own effect (a child of this component, so it runs first) focuses the first field;
  // move focus to Cancel afterwards.
  useEffect(() => {
    if (open) cancelRef.current?.focus({ preventScroll: true });
  }, [open]);

  return (
    <Modal open={open} onClose={onCancel} title={title} className="max-w-md" describedBy={descId}>
      <ConfirmBody
        descId={descId}
        description={description}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        onConfirm={onConfirm}
        onCancel={onCancel}
        requireText={requireText}
        hideConfirm={hideConfirm}
        cancelRef={cancelRef}
      >
        {children}
      </ConfirmBody>
    </Modal>
  );
}

/** Mounted only while the dialog is open, so the typed text starts empty every time. */
function ConfirmBody({
  descId,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  requireText,
  hideConfirm,
  cancelRef,
  children,
}: {
  descId: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  requireText?: string;
  hideConfirm: boolean;
  cancelRef: RefObject<HTMLButtonElement | null>;
  children?: ReactNode;
}) {
  const [typed, setTyped] = useState("");
  const ready = confirmTextMatches(typed, requireText);
  const inputId = useId();

  const swallowEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") e.preventDefault();
  };

  return (
    <div className="space-y-4">
      <div id={descId} className="text-sm text-[var(--muted-foreground)]">
        {description}
      </div>
      {children}
      {requireText && !hideConfirm && (
        <Input
          id={inputId}
          label={
            <>
              Type <strong className="font-semibold text-[var(--foreground)]">{requireText}</strong> to confirm
            </>
          }
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={swallowEnter}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      )}
      <div className="flex gap-3 pt-1">
        <Button ref={cancelRef} variant="secondary" onClick={onCancel} className="flex-1">
          {cancelLabel}
        </Button>
        {!hideConfirm && (
          <Button variant="danger" onClick={onConfirm} disabled={!ready} className="flex-1">
            {confirmLabel}
          </Button>
        )}
      </div>
    </div>
  );
}
