"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Switch } from "@bms-carvolf/ui/switch";
import { saveInventorySettings } from "@bms-carvolf/core/features/settings/actions";

/**
 * Track Inventory, on the left of the Parts Catalogue filter row. Shown only to people who
 * may change garage settings (Settings S); each change is confirmed first, because it re-syncs
 * open job cards (features/settings/stock-tracking.ts).
 */
export function StockTrackingSwitch({ trackQuantity }: { trackQuantity: boolean }) {
  const router = useRouter();
  // The asked-for state stays set while the dialog animates out, so its text doesn't flip.
  const [next, setNext] = useState(!trackQuantity);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const r = await saveInventorySettings({ trackQuantity: next });
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <label className="flex h-10 shrink-0 self-center items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm font-medium whitespace-nowrap text-foreground">
        Track Inventory
        <Switch checked={trackQuantity} onCheckedChange={(v) => {
            setNext(v);
            setOpen(true);
          }} aria-label={`Track Inventory: ${trackQuantity ? "on" : "off"}`} />
      </label>
      <Dialog open={open} onOpenChange={(o) => !o && !pending && setOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{next ? "Turn on Track Inventory?" : "Turn off Track Inventory?"}</DialogTitle>
            <DialogDescription>
              {next
                ? "Stock is counted from zero. Record what you have with Adjust Stock: open job cards reserve parts again, and parts not in stock wait until received."
                : "Stock is no longer counted and quantities are hidden. Stock held for open job cards is released, and staff mark parts In Stock or Out of Stock. Quantities recorded so far come back if you turn it on again."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button onClick={confirm} disabled={pending}>
              {pending ? "Saving…" : next ? "Turn On" : "Turn Off"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
