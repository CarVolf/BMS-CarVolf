"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Presence } from "@bms-carvolf/ui/presence";
import { deletePlanAction } from "@bms-carvolf/core/features/platform/plans/actions";

/**
 * Edit and Delete on a plans row (Super Admin). Edit opens the plan dialog through ?edit=.
 * A plan garages are on now can't be deleted (move them first). One garages were on before is
 * deleted from lists but kept for their subscription history; the dialog says so.
 */
export function PlanRowMenu({ planId, planName, liveGarages, everUsed }: { planId: string; planName: string; liveGarages: number; everUsed: boolean }) {
  const router = useRouter();
  const [removing, setRemoving] = useState(false);
  const [pending, startTransition] = useTransition();
  const blocked = liveGarages
    ? `${liveGarages} ${liveGarages === 1 ? "garage is" : "garages are"} on ${planName}. Move ${liveGarages === 1 ? "it" : "them"} to another plan first, or edit the plan and set it Inactive.`
    : null;
  const what = everUsed
    ? "It leaves Plans and can't be chosen again. Garages that were on it keep it in their past subscriptions, so their history stays as it was. This can't be undone."
    : "No garage has ever been on it. Its plan access is deleted with it. This can't be undone.";

  return (
    <span className="flex justify-end gap-0.5">
      <Button size="icon-sm" variant="ghost" aria-label={`Edit ${planName}`} onClick={() => router.push(`/admin/plans?edit=${planId}`, { scroll: false })}>
        <Pencil />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={`Delete ${planName}`} onClick={() => setRemoving(true)}>
        <Trash2 />
      </Button>
      <Presence open={removing}>
        {(o) => (
          <Dialog open={o} onOpenChange={setRemoving}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{blocked ? `${planName} can't be deleted` : `Delete plan ${planName}?`}</DialogTitle>
                <DialogDescription>{blocked ?? what}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="ghost">{blocked ? "Close" : "Cancel"}</Button>
                </DialogClose>
                {blocked ? (
                  <Button variant="outline" onClick={() => router.push(`/admin/plans?edit=${planId}`, { scroll: false })}>
                    Edit Plan
                  </Button>
                ) : (
                  <Button
                    variant="destructive"
                    disabled={pending}
                    onClick={() =>
                      startTransition(async () => {
                        const r = await deletePlanAction(planId);
                        if (!r.ok) {
                          toast.error(r.message);
                          return;
                        }
                        toast.success(r.message);
                        setRemoving(false);
                        router.refresh();
                      })
                    }
                  >
                    {pending ? "Deleting…" : "Delete Plan"}
                  </Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </Presence>
    </span>
  );
}
