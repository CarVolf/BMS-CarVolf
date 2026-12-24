"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { FieldValues, Path, UseFormSetError } from "react-hook-form";
import { toast } from "sonner";
import { Pencil, Trash2 } from "lucide-react";
import { ComboboxInput, type Option } from "@/components/forms/fields";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import type { ActionResult } from "@bms-carvolf/core/lib/action";
import { useKept } from "@bms-carvolf/ui/presence-for";
import { useIsSuperAdmin } from "../console-role";

/** Edit and delete at the end of a row. Delete is left out when the caller passes no handler. */
export function RowActions({ label, onEdit, onDelete }: { label: string; onEdit?: () => void; onDelete?: () => void }) {
  return (
    <div className="flex justify-end gap-0.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
      {onEdit && (
        <Button size="icon-sm" variant="ghost" aria-label={`Edit ${label}`} onClick={onEdit}>
          <Pencil />
        </Button>
      )}
      {onDelete && (
        <Button size="icon-sm" variant="ghost" aria-label={`Delete ${label}`} onClick={onDelete}>
          <Trash2 />
        </Button>
      )}
    </div>
  );
}

/** Confirm a delete that names the object; the server re-checks that nothing uses it. */
/**
 * What a row's Delete opens: `description` overrides the dialog's text (say what goes with it);
 * `blocked` says why it can't be deleted, and the dialog then offers no delete button.
 */
/** `final`: the block can't be overridden, even by a Super Admin (the database refuses it). */
export type RemoveTarget = { id: string; label: string; description?: string; blocked?: string; final?: boolean };

const OVERRIDE_NOTE = "As Super Admin you can delete it anyway. Garage records keep their own copy of the name but lose the link to it. This can't be undone.";

export function DeleteDialog({
  target,
  noun,
  description,
  onClose,
  action,
}: {
  target: RemoveTarget | null;
  noun: string;
  description: string;
  onClose: () => void;
  action: (id: string, force?: boolean) => Promise<ActionResult<unknown>>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const superAdmin = useIsSuperAdmin();
  // Keep the name on screen while the dialog fades out after `target` is cleared.
  const shown = useKept(target);
  // In use: Admins can only close; a Super Admin may override (the server re-checks the role).
  const force = Boolean(shown?.blocked) && superAdmin && !shown?.final;
  return (
    <Dialog open={Boolean(target)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{force ? `${shown?.label} is in use` : shown?.blocked ? `${shown.label} can't be deleted` : `Delete ${noun} ${shown?.label ?? ""}?`}</DialogTitle>
          <DialogDescription>{shown?.blocked ?? shown?.description ?? description}</DialogDescription>
        </DialogHeader>
        {force && <p className="rounded-md border border-error/30 bg-error-subtle px-3 py-2 text-sm text-error-text">{OVERRIDE_NOTE}</p>}
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">{shown?.blocked && !force ? "Close" : "Cancel"}</Button></DialogClose>
          {(!shown?.blocked || force) && <Button
            variant="destructive"
            disabled={pending}
            onClick={() =>
              target &&
              startTransition(async () => {
                const r = await action(target.id, force || undefined);
                if (!r.ok) {
                  toast.error(r.message);
                  return;
                }
                toast.success(r.message ?? "Deleted.");
                onClose();
                router.refresh();
              })
            }
          >
            {pending ? "Deleting…" : force ? "Delete Anyway" : `Delete ${noun.replace(/\b\w/g, (c) => c.toUpperCase())}`}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Dialog shell for a master form. The form posts (method="post") so nothing lands in the URL before hydration. */
export function FormDialog({
  title,
  description,
  formId,
  submitLabel,
  pending,
  open,
  onClose,
  onSubmit,
  children,
  wide,
}: {
  title: string;
  description?: string;
  formId: string;
  submitLabel: string;
  pending: boolean;
  /** From the caller's <Presence>, so the dialog animates in and out. */
  open: boolean;
  onClose: () => void;
  onSubmit: React.FormEventHandler<HTMLFormElement>;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={wide ? "sm:max-w-xl" : "sm:max-w-md"}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <form id={formId} method="post" onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
          {children}
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form={formId} disabled={pending}>
            {pending ? "Saving…" : submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Runs a save action: field errors go back onto the form, success toasts, closes and refreshes. */
export function useSave<T extends FieldValues, R>(setError: UseFormSetError<T>, onDone: () => void) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const run = (call: () => Promise<ActionResult<R>>) =>
    startTransition(async () => {
      const result = await call();
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) setError(field as Path<T>, { message: messages[0] });
        toast.error(result.message);
        return;
      }
      toast.success(result.message ?? "Saved.");
      onDone();
      router.refresh();
    });
  return { pending, run };
}

/** Searchable filter bound to one query param; clears `resets` params (e.g. model when the make changes). */
export function UrlComboboxFilter({ param, label, options, resets = [] }: { param: string; label: string; options: Option[]; resets?: string[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <div className="w-56">
      <ComboboxInput
        aria-label={label}
        placeholder={`${label}: All`}
        value={params.get(param) ?? ""}
        options={options}
        onChange={(value) => {
          const next = new URLSearchParams(params);
          if (value) next.set(param, value);
          else next.delete(param);
          for (const r of resets) next.delete(r);
          next.delete("page");
          router.replace(`${pathname}?${next.toString()}`, { scroll: false });
        }}
      />
    </div>
  );
}

/** Local open/close state for "add" and "edit" dialogs keyed by row. */
export function useEditing<T>() {
  const [editing, setEditing] = useState<T | "new" | null>(null);
  const [removing, setRemoving] = useState<RemoveTarget | null>(null);
  return { editing, setEditing, removing, setRemoving };
}
