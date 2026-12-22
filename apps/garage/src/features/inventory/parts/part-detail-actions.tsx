"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArchiveRestore, CircleCheck, CircleSlash, Pencil, SlidersHorizontal, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { restoreParts, setPartAvailability } from "@bms-carvolf/core/features/inventory/parts/actions";
import { AdjustStockDialog } from "./adjust-stock-dialog";
import { PartForm } from "./part-form";
import { RemovePartsDialog } from "./remove-parts-dialog";
import type { AdjustablePart, PartFormOptions } from "@bms-carvolf/core/features/inventory/parts/queries";
import type { PartInput } from "@bms-carvolf/core/features/inventory/parts/schemas";
import { Presence } from "@bms-carvolf/ui/presence";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";

/**
 * Part page header: Delete, Edit, and Adjust Stock (or Mark In / Out of Stock when the garage doesn't count stock), each only with its right.
 * An archived part offers only Restore, with the delete right.
 */
export function PartDetailActions({
  partId,
  name,
  partNumber,
  defaults,
  options,
  adjustable,
  branchName,
  hasJobs,
  can,
  isAvailable = null,
  archived = false,
}: {
  partId: string;
  name: string;
  partNumber: string;
  defaults: PartInput;
  options: PartFormOptions;
  adjustable: AdjustablePart | null;
  branchName: string;
  hasJobs: boolean;
  can: { edit: boolean; delete: boolean };
  /** Set only when the garage doesn't count stock: the part's hand-marked In Stock / Out of Stock. */
  isAvailable?: boolean | null;
  archived?: boolean;
}) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const removeInput = useMemo(() => ({ ids: [partId] }), [partId]);

  if (archived) {
    return can.delete ? (
      <Button
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await restoreParts({ ids: [partId] });
            if (!r.ok) {
              toast.error(r.message);
              return;
            }
            toast.success(r.message);
            router.refresh();
          })
        }
      >
        <ArchiveRestore />
        {pending ? "Restoring\u2026" : "Restore Part"}
      </Button>
    ) : null;
  }

  return (
    <>
      {can.delete && (
        <Button variant="ghost" onClick={() => setDeleteOpen(true)}>
          <Trash2 />
          Delete
        </Button>
      )}
      {can.edit && (
        <Button variant="outline" onClick={() => setEditOpen(true)}>
          <Pencil />
          Edit
        </Button>
      )}
      {can.edit && isAvailable !== null && (
        <Button
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const r = await setPartAvailability({ ids: [partId], available: !isAvailable });
              if (!r.ok) {
                toast.error(r.message);
                return;
              }
              toast.success(r.message);
              router.refresh();
            })
          }
        >
          {isAvailable ? <CircleSlash /> : <CircleCheck />}
          {isAvailable ? "Mark Out of Stock" : "Mark In Stock"}
        </Button>
      )}
      {can.edit && adjustable && (
        <Button onClick={() => setAdjustOpen(true)}>
          <SlidersHorizontal />
          Adjust Stock
        </Button>
      )}
      <Presence open={editOpen}>{(o) => <PartForm open={o} onOpenChange={setEditOpen} options={options} partId={partId} defaults={defaults} branchName={branchName} trackQuantity={isAvailable === null} />}</Presence>
      <PresenceFor value={adjustOpen ? adjustable : null}>
        {(part, o) => <AdjustStockDialog open={o} onOpenChange={setAdjustOpen} parts={[part]} partId={partId} branchName={branchName} hasJobs={hasJobs} />}
      </PresenceFor>
      <RemovePartsDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        input={removeInput}
        count={1}
        title={`Delete ${name} (${partNumber})?`}
        onDone={() => router.push("/inventory/parts")}
      />
    </>
  );
}
