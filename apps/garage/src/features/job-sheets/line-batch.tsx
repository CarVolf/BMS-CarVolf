"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Layers } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { RadioGroup, RadioGroupItem } from "@bms-carvolf/ui/radio-group";
import { cn } from "@bms-carvolf/ui/utils";
import { batchLabel, type BatchView } from "@bms-carvolf/core/features/inventory/batches/schemas";
import { chooseBatch } from "@bms-carvolf/core/features/job-sheets/actions";
import { formatQty } from "@bms-carvolf/core/lib/quantity";
import { formatDate } from "@bms-carvolf/utils/format";

type Line = {
  id: string;
  description: string;
  unit: string | null;
  availability: string | null;
  batchId: string | null;
  expiredReason: string | null;
  batches: { inStock: BatchView[]; used: { batchNo: string | null; expiresOn: string | null; quantity: string }[] } | null;
};

/** Under a part that keeps batches: what it used, or where it will come from. */
export function LineBatch({ woId, line, editable, canApprove }: { woId: string; line: Line; editable: boolean; canApprove: boolean }) {
  const [open, setOpen] = useState(false);
  if (!line.batches) return null;
  const { inStock, used } = line.batches;
  if (line.availability === "issued") {
    if (!used.length) return null;
    return (
      <p className="mt-1 text-xs text-muted-foreground">
        {used.length === 1 ? "Batch " : "Batches "}
        {used.map((u) => `${batchLabel(u)}${used.length > 1 ? ` × ${formatQty(u.quantity)}` : ""}${u.expiresOn ? ` (expires ${formatDate(u.expiresOn)})` : ""}`).join(", ")}
      </p>
    );
  }
  const chosen = inStock.find((b) => b.id === line.batchId);
  const onlyExpired = inStock.length > 0 && inStock.every((b) => b.expired) && !line.expiredReason;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span className={cn(onlyExpired && "text-destructive")}>
        {onlyExpired ? "Only expired stock is left" : chosen ? `From batch ${batchLabel(chosen)}` : "Earliest expiry first"}
        {line.expiredReason && " · expired stock allowed"}
      </span>
      {editable && inStock.length > 0 && (
        <Button variant="outline" size="sm" className="h-7 px-2 text-xs" aria-label={`Batch for ${line.description}`} onClick={() => setOpen(true)}>
          <Layers />
          Batch
        </Button>
      )}
      <Presence open={open}>{(o) => <BatchDialog woId={woId} line={line} inStock={inStock} canApprove={canApprove} open={o} onOpenChange={setOpen} />}</Presence>
    </div>
  );
}

const AUTO = "auto";

function BatchDialog({ woId, line, inStock, canApprove, open, onOpenChange }: { woId: string; line: Line; inStock: BatchView[]; canApprove: boolean; open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [pick, setPick] = useState(inStock.some((b) => b.id === line.batchId) ? line.batchId! : AUTO);
  const [reason, setReason] = useState(line.expiredReason ?? "");
  const [error, setError] = useState<string | null>(null);
  const batch = inStock.find((b) => b.id === pick);
  // Expired stock comes into it when it is picked, or when there is nothing else.
  const expired = batch ? batch.expired : inStock.every((b) => b.expired);

  function save() {
    if (expired && canApprove && reason.trim().length < 3) return setError("Say why expired stock is all right here.");
    setError(null);
    startTransition(async () => {
      const r = await chooseBatch(woId, line.id, { batchId: pick === AUTO ? null : pick, expiredReason: expired ? reason : "" });
      if (!r.ok) return setError(r.message);
      toast.success(r.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="pr-6">Batch for {line.description}</DialogTitle>
          <DialogDescription>It leaves stock at Work Complete. If this batch runs short, the rest comes from the next to expire.</DialogDescription>
        </DialogHeader>
        <RadioGroup value={pick} onValueChange={(v) => { setPick(v); setError(null); }} aria-label="Batch" className="gap-0">
          <label className="flex min-h-11 items-center gap-3 border-b border-border py-2 text-sm">
            <RadioGroupItem value={AUTO} />
            Earliest expiry first
          </label>
          {inStock.map((b) => (
            <label key={b.id} className="flex min-h-11 items-center gap-3 border-b border-border py-2 text-sm">
              <RadioGroupItem value={b.id} disabled={b.expired && !canApprove} />
              <span className="min-w-0 flex-1">
                <span className={cn(b.batchNo && "font-mono")}>{batchLabel(b)}</span>
                <span className={cn("block text-xs", b.expired ? "text-destructive" : "text-muted-foreground")}>{b.expiresOn ? `${b.expired ? "Expired" : "Expires"} ${formatDate(b.expiresOn)}` : "No expiry date"}</span>
              </span>
              <span className="whitespace-nowrap text-muted-foreground tabular-nums">{formatQty(b.onHand, line.unit)}</span>
            </label>
          ))}
        </RadioGroup>
        {expired &&
          (canApprove ? (
            <FormField label="Reason for Using Expired Stock" required error={error ?? undefined} help="Kept on the visit's timeline.">
              {(p) => <Input {...p} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} maxLength={300} placeholder="Tested on a panel today, sets normally" />}
            </FormField>
          ) : (
            <p className="text-sm text-destructive">Only expired stock is left. Someone with the Inventory settings right can allow it here, or receive fresh stock.</p>
          ))}
        {error && !(expired && canApprove) && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button onClick={save} disabled={pending || (expired && !canApprove)}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
