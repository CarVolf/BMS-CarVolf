"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { Switch } from "@bms-carvolf/ui/switch";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { formatDate } from "@bms-carvolf/utils/format";
import { setProductLineAction } from "@bms-carvolf/core/features/platform/products/actions";
import type { GarageProductLines, ProductLineRow } from "@bms-carvolf/core/features/platform/products/queries";
import { REMOVAL_LOCKED } from "@bms-carvolf/core/features/platform/products/schemas";

type Props = GarageProductLines & { superAdmin: boolean; removable: boolean };

/**
 * The product lines one garage has. A Super Admin switches them, with a reason that lands in the
 * garage's activity log; other admins see them. The server checks both again.
 */
export function ProductLinesPanel({ garage, planName, lines, superAdmin, removable }: Props) {
  const [change, setChange] = useState<ProductLineRow | null>(null);
  const onCount = lines.filter((l) => l.on).length;
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="py-4">
        <CardTitle>Product Lines</CardTitle>
        <CardDescription>
          Each line brings its own screens. Customers, vehicles, invoices, payments and staff stay whichever lines are on.
          {superAdmin ? "" : " Only a Super Admin can change them."}
        </CardDescription>
      </CardHeader>
      <ul>
        {lines.map((l) => {
          const lock = !l.on || !superAdmin ? null : !removable ? REMOVAL_LOCKED : onCount === 1 ? "A garage needs at least one product line." : null;
          const lockId = `product-lock-${l.key}`;
          return (
            <li key={l.key} className="flex items-center gap-4 border-t border-border px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground">{l.label}</p>
                <PlanNote line={l} planName={planName} />
                {l.on && l.since && l.by && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Switched on by {l.by} on {formatDate(l.since)}
                  </p>
                )}
                {lock && (
                  <p id={lockId} className="mt-0.5 text-xs text-muted-foreground">
                    {lock}
                  </p>
                )}
              </div>
              {superAdmin ? (
                <Switch checked={l.on} disabled={lock !== null} onCheckedChange={() => setChange(l)} aria-label={l.label} aria-describedby={lock ? lockId : undefined} />
              ) : (
                <span className="text-sm text-muted-foreground">{l.on ? "On" : "Off"}</span>
              )}
            </li>
          );
        })}
      </ul>
      <PresenceFor value={change}>{(line, o) => <ChangeDialog garage={garage} planName={planName} line={line} open={o} onClose={() => setChange(null)} />}</PresenceFor>
    </Card>
  );
}

/** What the garage gets from the line on its plan. A line never adds a screen the plan lacks. */
function PlanNote({ line, planName }: { line: ProductLineRow; planName: string | null }) {
  const plan = planName ? `The ${planName} plan` : "The garage has no live plan, which";
  if (line.included.length === 0) {
    return <p className="text-sm text-warning-text">{plan} includes none of its screens, so staff see nothing from this line.</p>;
  }
  return (
    <p className="text-sm text-muted-foreground">
      {line.included.join(", ")}
      {line.leftOut.length ? `. Not in the plan: ${line.leftOut.join(", ")}` : ""}
    </p>
  );
}

function ChangeDialog({ garage, planName, line, open, onClose }: { garage: GarageProductLines["garage"]; planName: string | null; line: ProductLineRow; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const next = !line.on;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const r = await setProductLineAction({ garageId: garage.id, productKey: line.key, enabled: next, reason });
      if (!r.ok) {
        setError(r.fieldErrors?.reason?.[0] ?? r.message);
        return;
      }
      toast.success(r.message);
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Switch {line.label} {next ? "on" : "off"} for {garage.name}?
          </DialogTitle>
          <DialogDescription>
            {next
              ? line.included.length
                ? "Staff see its screens within a minute, if their role allows it."
                : `${planName ? `The ${planName} plan` : "The garage"} includes none of its screens, so staff see nothing until the plan changes.`
              : `Its screens disappear for everyone within a minute. Their data is kept.${line.openWork ? ` This hides ${line.openWork}.` : ""}`}
          </DialogDescription>
        </DialogHeader>
        <form id="product-line-form" method="post" onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <FormField label="Reason" required error={error ?? undefined} help="Saved in the garage's activity log.">
            {(p) => <Textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} placeholder={next ? "Parts shop opened a workshop" : "Owner closed the workshop and sells parts only"} />}
          </FormField>
        </form>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button type="submit" form="product-line-form" variant={next ? "default" : "destructive"} disabled={busy}>
            {busy ? "Saving…" : next ? "Switch On" : "Switch Off"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
