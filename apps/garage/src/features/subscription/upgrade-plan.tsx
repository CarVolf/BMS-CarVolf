"use client";

import { useState } from "react";
import { ArrowUpCircle } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Presence } from "@bms-carvolf/ui/presence";
import { PlanPicker } from "./plan-picker";
import type { PlanCard } from "@bms-carvolf/core/features/subscription/queries";
import type { CurrentPlan, Usage } from "@bms-carvolf/core/features/subscription/rules";

/**
 * Subscription → Upgrade Plan: the page shows only the garage's own plan; the full plan list
 * opens here when someone wants to change it.
 */
export function UpgradePlanButton({ plans, current, usage }: { plans: PlanCard[]; current: CurrentPlan; usage: Usage }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <ArrowUpCircle />
        {current ? "Upgrade Plan" : "Choose a Plan"}
      </Button>
      <Presence open={open}>
        {(o) => (
          <Dialog open={o} onOpenChange={setOpen}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-6xl">
              <DialogHeader>
                <DialogTitle>{current ? "Change Plan" : "Choose a Plan"}</DialogTitle>
                <DialogDescription>
                  Moving to a cheaper plan within its limits takes effect now. Upgrades and yearly billing go to CarVolf as a request; Plan Details then shows
                  what happens next.
                </DialogDescription>
              </DialogHeader>
              <PlanPicker plans={plans} current={current} usage={usage} canSwitch />
            </DialogContent>
          </Dialog>
        )}
      </Presence>
    </>
  );
}
