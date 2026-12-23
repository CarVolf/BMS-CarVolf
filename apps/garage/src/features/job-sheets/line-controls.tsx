"use client";

import { useState } from "react";
import Link from "next/link";
import { ClipboardList, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { createPoForShortages, removeLine } from "@bms-carvolf/core/features/job-sheets/actions";
import { useSheetAction } from "./sheet-actions";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { SECTION_BUTTON } from "./quick-actions";

/** Row action: remove an un-fitted line (its reservation goes back to stock). */
export function RemoveLineButton({ woId, lineId, description }: { woId: string; lineId: string; description: string }) {
  const [open, setOpen] = useState(false);
  const { pending, run } = useSheetAction();
  return (
    <>
      <Button variant="ghost" size="icon" aria-label={`Remove ${description}`} onClick={() => setOpen(true)}>
        <Trash2 />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Remove {description}?</DialogTitle>
            <DialogDescription>Any stock reserved for it goes back to the store. The estimate isn&apos;t changed.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Keep</Button></DialogClose>
            <Button variant="destructive" disabled={pending} onClick={() => run(() => removeLine(woId, lineId), () => setOpen(false))}>
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Raise a draft PO for the pending shortfalls. Same size as Add Service / Part / Labour beside it. */
export function CreatePoButton({ woId, pendingCount }: { woId: string; pendingCount: number }) {
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<{ id: string; number: string } | null>(null);
  const { pending, run } = useSheetAction();
  return (
    <>
      <Button size="sm" variant="outline" className={SECTION_BUTTON} onClick={() => setOpen(true)}>
        <ClipboardList />
        Create PO
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setCreated(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{created ? `${created.number} saved as a draft` : "Create a purchase order?"}</DialogTitle>
            <DialogDescription>
              {created
                ? "Review and place it with the supplier from Purchase Orders. When the parts arrive, they're reserved for this job card automatically."
                : `A draft PO goes to the default supplier (or no supplier yet, if none is set) for ${pendingCount === 1 ? "the part" : `${pendingCount} parts`} not yet on a purchase order, delivered to this branch.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {created ? (
              <Button asChild><Link href={`/inventory/purchase-orders/${created.id}`} {...NEW_TAB}>Open {created.number}</Link></Button>
            ) : (
              <>
                <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
                <Button
                  disabled={pending}
                  onClick={() =>
                    run(async () => {
                      const r = await createPoForShortages(woId);
                      if (r.ok) setCreated(r.data);
                      return r;
                    })
                  }
                >
                  Create PO
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
