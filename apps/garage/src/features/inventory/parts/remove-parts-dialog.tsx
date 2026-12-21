"use client";

import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Skeleton } from "@bms-carvolf/ui/skeleton";
import { formatNumber } from "@bms-carvolf/utils/format";
import { deleteParts, previewPartRemoval, type BulkDeleteInput, type RemovalGroup, type RemovalPreview } from "@bms-carvolf/core/features/inventory/parts/actions";

const partsLabel = (n: number) => `${formatNumber(n)} ${n === 1 ? "part" : "parts"}`;

/** The confirm button names both outcomes: "Archive 3 Parts", "Delete 1 Part", "Archive 3 and Delete 2". */
function confirmLabel(archive: number, remove: number) {
  const title = (n: number) => `${formatNumber(n)} ${n === 1 ? "Part" : "Parts"}`;
  if (archive && remove) return `Archive ${formatNumber(archive)} and Delete ${formatNumber(remove)}`;
  return archive ? `Archive ${title(archive)}` : `Delete ${title(remove)}`;
}

function Group({ heading, note, group }: { heading: string; note: string; group: RemovalGroup }) {
  const more = group.count - group.names.length;
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-medium">{heading}</h3>
      <p className="text-sm text-muted-foreground">{note}</p>
      <ul className="space-y-0.5 text-sm">
        {group.names.map((p) => (
          <li key={p.id} className="flex min-w-0 gap-2">
            <span className="shrink-0 font-mono text-muted-foreground">{p.partNumber}</span>
            <span className="truncate">{p.name}</span>
          </li>
        ))}
        {more > 0 && <li className="text-muted-foreground">and {partsLabel(more)} more</li>}
      </ul>
    </section>
  );
}

/**
 * Delete confirm for one part or many. Asks the server first which parts would be archived (they
 * have stock movements, purchase orders or documents) and which deleted (they never moved), and
 * names both. The delete decides again on the server, so its toast says what actually happened.
 */
export function RemovePartsDialog({
  open,
  onOpenChange,
  input,
  count,
  title,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  input: BulkDeleteInput;
  /** Parts selected, for the title before the preview arrives. */
  count: number;
  /** Title override for one part, e.g. "Delete Brake pads — front (BP-SW-1102)?". */
  title?: string;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState<{ for: BulkDeleteInput; result: Awaited<ReturnType<typeof previewPartRemoval>> } | null>(null);
  const [deleting, startDelete] = useTransition();

  useEffect(() => {
    if (!open) return;
    let live = true;
    previewPartRemoval(input).then(
      (result) => live && setPreview({ for: input, result }),
      () => live && setPreview({ for: input, result: { ok: false, message: "Couldn\u2019t check these parts. Close and try again." } }),
    );
    return () => {
      live = false;
    };
  }, [open, input]);

  // A preview made for an earlier selection doesn't count.
  const current = preview?.for === input ? preview.result : null;
  const plan: RemovalPreview | null = current?.ok ? current.data : null;
  const acting = plan ? plan.archive.count + plan.remove.count : 0;

  const confirm = () =>
    startDelete(async () => {
      const r = await deleteParts(input);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message ?? "Done.");
      onOpenChange(false);
      onDone();
    });

  return (
    <Dialog open={open} onOpenChange={(o) => !deleting && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title ?? `Delete ${partsLabel(count)}?`}</DialogTitle>
          <DialogDescription>
            {current && !current.ok
              ? current.message
              : "Parts with stock movements, purchase orders, estimates, job cards or invoices are archived, not deleted: their history stays and you can restore them from Archived."}
          </DialogDescription>
        </DialogHeader>
        {!current && (
          <div className="space-y-2" aria-busy="true" aria-label="Checking the parts">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        )}
        {plan && (
          <div className="max-h-80 space-y-4 overflow-y-auto">
            {plan.archive.count > 0 && (
              <Group
                heading={`Archived: ${partsLabel(plan.archive.count)}`}
                note={
                  plan.archive.stocked
                    ? `Stock ledger and purchase orders are kept. ${partsLabel(plan.archive.stocked)} still ${plan.archive.stocked === 1 ? "has" : "have"} stock on hand, which leaves Stock Valuation until restored.`
                    : "Stock ledger and purchase orders are kept."
                }
                group={plan.archive}
              />
            )}
            {plan.remove.count > 0 && <Group heading={`Deleted: ${partsLabel(plan.remove.count)}`} note="They never moved and appear on no document. This can\u2019t be undone." group={plan.remove} />}
            {plan.kept.count > 0 && <Group heading={`Kept: ${partsLabel(plan.kept.count)}`} note="They\u2019re on open job cards. Issue them or remove them from those job cards first." group={plan.kept} />}
            {acting === 0 && plan.kept.count === 0 && <p className="text-sm text-muted-foreground">These parts are already deleted. Refresh the list.</p>}
          </div>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost" disabled={deleting}>
              Cancel
            </Button>
          </DialogClose>
          <Button variant="destructive" disabled={deleting || !plan || acting === 0} onClick={confirm}>
            {deleting ? "Deleting\u2026" : plan && acting > 0 ? confirmLabel(plan.archive.count, plan.remove.count) : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
