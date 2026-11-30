"use client";

import { useCallback, useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { deleteConfirmed, deleteWithUndo, type DeleteUndoOptions } from "@/store/delete-undo";
import { truncateLabel, type UndoKind } from "@/lib/undo-delete";

/**
 * Single-row delete for a page (T30): deletes at once with an Undo toast. If the row could not be
 * re-created safely (see `buildUndoPayload`), nothing is deleted yet and `dialog` asks first.
 * Render `{dialog}` once in the page.
 *
 * `label` names the row in the fallback dialog ("Delete <label>?").
 */
export function useUndoableDelete(): {
  requestDelete: (kind: UndoKind, id: string, label: string, opts?: DeleteUndoOptions) => void;
  dialog: ReactNode;
} {
  const [pending, setPending] = useState<{ kind: UndoKind; id: string; label: string; opts?: DeleteUndoOptions } | null>(null);

  const requestDelete = useCallback((kind: UndoKind, id: string, label: string, opts?: DeleteUndoOptions) => {
    if (deleteWithUndo(kind, id, opts) === "unsafe") setPending({ kind, id, label, opts });
  }, []);

  const dialog = (
    <ConfirmDialog
      open={pending !== null}
      title="Delete this item?"
      description={
        <>
          <strong className="font-medium text-[var(--foreground)]">{pending ? truncateLabel(pending.label) : ""}</strong>{" "}
          will be deleted. This cannot be undone.
        </>
      }
      confirmLabel="Delete"
      onCancel={() => setPending(null)}
      onConfirm={() => {
        if (pending) {
          deleteConfirmed(pending.kind, pending.id);
          pending.opts?.onChange?.();
        }
        setPending(null);
      }}
    />
  );

  return { requestDelete, dialog };
}
