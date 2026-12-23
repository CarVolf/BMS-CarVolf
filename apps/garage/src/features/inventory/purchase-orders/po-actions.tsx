"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Ban, PackageCheck, Pencil, Printer, Send } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { formatINR } from "@bms-carvolf/utils/format";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";
import { cancelOrder, placeOrder, receiveItems } from "@bms-carvolf/core/features/inventory/purchase-orders/actions";
import { receiveSchema, type PoStatus, type ReceiveInput } from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { BatchFields } from "@/features/inventory/batches/batch-fields";
import { Presence } from "@bms-carvolf/ui/presence";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";

export type ReceivableLine = {
  id: string;
  partNumber: string;
  partName: string;
  unit: string;
  remaining: string;
  unitCost: number | null;
  keepsBatches: boolean;
};

/** Header actions by state. Draft: Cancel · Edit · Place Order. Placed: Cancel (nothing received) · Print · Receive Items. */
export function PurchaseOrderActions({
  poId,
  number,
  status,
  anyReceived,
  lines,
  can,
}: {
  poId: string;
  number: string;
  status: PoStatus;
  anyReceived: boolean;
  lines: ReceivableLine[];
  can: { edit: boolean; cancel: boolean };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const receivable = status === "pending" || status === "partially_received";
  const cancellable = can.cancel && (status === "draft" || (status === "pending" && !anyReceived));

  function run(action: () => Promise<{ ok: boolean; message?: string }>, close: () => void) {
    startTransition(async () => {
      const r = await action();
      if (!r.ok) {
        toast.error(r.message ?? "Couldn't update the purchase order.");
        return;
      }
      toast.success(r.message);
      close();
      router.refresh();
    });
  }

  return (
    <>
      {cancellable && (
        <Button variant="ghost" onClick={() => setCancelOpen(true)}>
          <Ban />
          Cancel PO
        </Button>
      )}
      {status === "draft" && can.edit && (
        <Button variant="outline" asChild><Link href={`/inventory/purchase-orders/${poId}/edit`}><Pencil />Edit</Link></Button>
      )}
      {status !== "draft" && (
        <Button variant="outline" asChild><Link href={`/inventory/purchase-orders/${poId}/print`} {...NEW_TAB}><Printer />Print</Link></Button>
      )}
      {status === "draft" && can.edit && (
        <Button onClick={() => setPlaceOpen(true)}>
          <Send />
          Place Order
        </Button>
      )}
      {receivable && can.edit && (
        <Button onClick={() => setReceiveOpen(true)}>
          <PackageCheck />
          Receive Items
        </Button>
      )}

      <Dialog open={placeOpen} onOpenChange={setPlaceOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Place {number}?</DialogTitle>
            <DialogDescription>The order is marked as sent to the supplier and can no longer be edited.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Not Yet</Button></DialogClose>
            <Button disabled={pending} onClick={() => run(() => placeOrder(poId), () => setPlaceOpen(false))}>
              Place Order
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel {number}?</DialogTitle>
            <DialogDescription>The order stays on record as cancelled. Stock isn&apos;t affected.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="ghost">Keep Order</Button></DialogClose>
            <Button variant="destructive" disabled={pending} onClick={() => run(() => cancelOrder(poId), () => setCancelOpen(false))}>
              Cancel PO
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Presence open={receiveOpen}>{(o) => <ReceiveDialog poId={poId} number={number} lines={lines} open={o} onOpenChange={setReceiveOpen} />}</Presence>
    </>
  );
}

function ReceiveDialog({
  poId,
  number,
  lines,
  open,
  onOpenChange,
}: {
  poId: string;
  number: string;
  lines: ReceivableLine[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const open_ = lines.filter((l) => toMilli(l.remaining) > 0);
  const form = useForm<ReceiveInput>({
    resolver: zodResolver(receiveSchema, undefined, { raw: true }) as never,
    defaultValues: { lines: open_.map((l) => ({ lineId: l.id, quantity: l.remaining, unitCost: "", batchNo: "", expiresOn: "" })) },
  });
  const { register, handleSubmit, setError, setValue, control, formState } = form;
  const batches = useWatch({ control, name: "lines" });
  const errors = formState.errors;

  function submit(values: ReceiveInput) {
    // Quick check against what's outstanding; the server re-checks under a row lock.
    let bad = false;
    values.lines.forEach((v, i) => {
      const q = v.quantity?.trim() || "0";
      if (/^\d+(\.\d{1,3})?$/.test(q) && toMilli(q) > toMilli(open_[i]!.remaining)) {
        setError(`lines.${i}.quantity`, { message: `Only ${open_[i]!.remaining} left to receive.` });
        bad = true;
      }
    });
    if (bad) return;
    startTransition(async () => {
      const r = await receiveItems(poId, values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      onOpenChange(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Receive Items · {number}</DialogTitle>
          <DialogDescription>Enter what arrived. Received quantities go into stock at the delivery branch.</DialogDescription>
        </DialogHeader>
        <form id="receive-form" method="post" onSubmit={handleSubmit(submit)} noValidate>
          <div aria-hidden className="hidden gap-3 pb-2 text-sm font-medium text-muted-foreground sm:grid sm:grid-cols-[minmax(0,1fr)_120px_130px]">
            <span>Part</span>
            <span>Received Now</span>
            <span>Unit Cost (₹)</span>
          </div>
          <ul className="flex flex-col">
            {open_.map((l, i) => {
              const e = errors.lines?.[i];
              return (
                <li key={l.id} className="grid grid-cols-2 gap-3 border-t border-border py-3 sm:grid-cols-[minmax(0,1fr)_120px_130px] sm:items-start">
                  <div className="col-span-2 min-w-0 sm:col-span-1">
                    <p className="truncate text-sm font-medium">{l.partName}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono">{l.partNumber}</span> · {formatQty(l.remaining, l.unit)} to receive
                    </p>
                  </div>
                  <div className="flex flex-col gap-1">
                    <input type="hidden" {...register(`lines.${i}.lineId`)} />
                    <Input
                      aria-label={`Quantity received now, ${l.partName}`}
                      aria-invalid={e?.quantity ? true : undefined}
                      {...register(`lines.${i}.quantity`)}
                      inputMode="decimal"
                      className="tabular-nums"
                    />
                    {e?.quantity?.message && <p className="text-sm text-destructive">{e.quantity.message}</p>}
                  </div>
                  <div className="flex flex-col gap-1">
                    <Input
                      aria-label={`Unit cost in rupees, ${l.partName}`}
                      aria-invalid={e?.unitCost ? true : undefined}
                      {...register(`lines.${i}.unitCost`)}
                      inputMode="decimal"
                      className="tabular-nums"
                      placeholder={l.unitCost != null ? formatINR(l.unitCost / 100) : "Not priced"}
                    />
                    {e?.unitCost?.message && <p className="text-sm text-destructive">{e.unitCost.message}</p>}
                  </div>
                  {l.keepsBatches && (
                    <BatchFields
                      name={l.partName}
                      value={batches?.[i] ?? {}}
                      onChange={(v) => {
                        setValue(`lines.${i}.batchNo`, v.batchNo ?? "", { shouldDirty: true });
                        setValue(`lines.${i}.expiresOn`, v.expiresOn ?? "", { shouldDirty: true });
                      }}
                      errors={e}
                      className="col-span-2 sm:col-span-3"
                    />
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">Leave unit cost blank to keep the ordered price. Enter 0 to skip a part.{open_.some((l) => l.keepsBatches) && " If two batches of a part arrived, receive one, then the other."}</p>
        </form>
        <DialogFooter>
          <DialogClose asChild><Button variant="ghost">Cancel</Button></DialogClose>
          <Button type="submit" form="receive-form" disabled={pending}>
            {pending ? "Saving…" : "Receive Items"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
