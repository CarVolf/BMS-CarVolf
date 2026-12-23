"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Ban, PackageCheck, PackageX, Pencil, Printer, Send, Undo2 } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { cancelTransferAction, sendTransferAction, settleTransferAction } from "@bms-carvolf/core/features/inventory/transfers/actions";
import { settleSchema, type SettleInput, type SettleKind, type TransferStatus } from "@bms-carvolf/core/features/inventory/transfers/schemas";
import { NEW_TAB } from "@bms-carvolf/core/lib/new-tab";
import { formatQty, toMilli } from "@bms-carvolf/core/lib/quantity";

type Line = { id: string; name: string; partNumber: string; unit: string; left: string };
type Props = { id: string; number: string; status: TransferStatus; from: string; to: string; lines: Line[]; canEdit: boolean; own: { from: boolean; to: boolean } };

const COPY: Record<SettleKind, { button: string; title: (p: Props) => string; body: (p: Props) => string; column: string; go: string }> = {
  receive: { button: "Receive", title: (p) => `Receive ${p.number}`, body: (p) => `Enter what arrived at ${p.to}. Anything short stays on the way until ${p.from} brings it back or writes it off.`, column: "Arrived", go: "Receive" },
  bring_back: { button: "Bring Back", title: (p) => `Bring back ${p.number}`, body: (p) => `Enter what came back to ${p.from}. It goes into stock there.`, column: "Came Back", go: "Bring Back" },
  write_off: { button: "Write Off", title: (p) => `Write off on ${p.number}`, body: () => "Enter what was lost or damaged on the way. It has already left stock and won't return. This can't be undone.", column: "Lost", go: "Write Off" },
};

/** Draft: Cancel · Edit · Send, for the source. On the way: Receive for the destination; Bring Back and Write Off for the source. */
export function TransferActions(props: Props) {
  const { id, number, status, canEdit, own } = props;
  const router = useRouter();
  const [ask, setAsk] = useState<"send" | "cancel" | null>(null);
  const [settle, setSettle] = useState<SettleKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const sending = ask === "send";

  function confirm() {
    startTransition(async () => {
      const r = await (sending ? sendTransferAction(id) : cancelTransferAction(id));
      if (!r.ok) return setError(r.message);
      toast.success(r.message);
      setAsk(null);
      router.refresh();
    });
  }
  const open = (a: "send" | "cancel") => {
    setError(null);
    setAsk(a);
  };

  return (
    <>
      {status === "draft" && canEdit && own.from && (
        <>
          <Button variant="ghost" onClick={() => open("cancel")}>
            <Ban />
            Cancel Transfer
          </Button>
          <Button variant="outline" asChild>
            <Link href={`/inventory/transfers/${id}/edit`}>
              <Pencil />
              Edit
            </Link>
          </Button>
        </>
      )}
      {status !== "cancelled" && (
        <Button variant="outline" asChild>
          <Link href={`/inventory/transfers/${id}/print`} {...NEW_TAB}>
            <Printer />
            Print Challan
          </Link>
        </Button>
      )}
      {status === "draft" && canEdit && own.from && (
        <Button onClick={() => open("send")}>
          <Send />
          Send
        </Button>
      )}
      {status === "sent" && canEdit && own.from && (
        <>
          <Button variant="outline" onClick={() => setSettle("write_off")}>
            <PackageX />
            Write Off
          </Button>
          <Button variant="outline" onClick={() => setSettle("bring_back")}>
            <Undo2 />
            Bring Back
          </Button>
        </>
      )}
      {status === "sent" && canEdit && own.to && (
        <Button onClick={() => setSettle("receive")}>
          <PackageCheck />
          Receive
        </Button>
      )}
      <Dialog open={ask !== null} onOpenChange={(o) => !o && setAsk(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{sending ? `Send ${number}?` : `Cancel ${number}?`}</DialogTitle>
            <DialogDescription>{sending ? `The parts leave stock at ${props.from} now, and reach ${props.to} when they are received there.` : "Nothing has moved. The transfer stays on record as cancelled."}</DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{sending ? "Not Yet" : "Keep Transfer"}</Button>
            </DialogClose>
            <Button variant={sending ? "default" : "destructive"} disabled={pending} onClick={confirm}>
              {pending ? "Saving…" : sending ? "Send" : "Cancel Transfer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Presence open={settle !== null}>{(o) => settle && <SettleDialog key={settle} {...props} kind={settle} open={o} onClose={() => setSettle(null)} />}</Presence>
    </>
  );
}

function SettleDialog({ kind, open, onClose, ...props }: Props & { kind: SettleKind; open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const copy = COPY[kind];
  const lines = props.lines.filter((l) => toMilli(l.left) > 0);
  const form = useForm<SettleInput>({
    resolver: zodResolver(settleSchema, undefined, { raw: true }) as never,
    // Arrivals usually match what was sent; losses are typed, never assumed.
    defaultValues: { kind, reason: "", lines: lines.map((l) => ({ lineId: l.id, quantity: kind === "write_off" ? "" : l.left })) },
  });
  const { register, handleSubmit, setError, clearErrors, formState } = form;
  const errors = formState.errors;

  function submit(values: SettleInput) {
    setProblem(null);
    let bad = false;
    values.lines.forEach((v, i) => {
      if (toMilli(v.quantity?.trim() || "0") > toMilli(lines[i]!.left)) {
        setError(`lines.${i}.quantity`, { message: `Only ${lines[i]!.left} on the way.` });
        bad = true;
      }
    });
    if (bad) return;
    startTransition(async () => {
      const r = await settleTransferAction(props.id, values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        setProblem(r.message);
        return;
      }
      toast.success(r.message);
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{copy.title(props)}</DialogTitle>
          <DialogDescription>{copy.body(props)}</DialogDescription>
        </DialogHeader>
        <form id="settle-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-4" noValidate>
          <ul className="flex flex-col border-b border-border">
            {lines.map((l, i) => {
              const e = errors.lines?.[i]?.quantity;
              return (
                <li key={l.id} className="grid grid-cols-[minmax(0,1fr)_120px] items-start gap-3 border-t border-border py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{l.name}</p>
                    <p className="text-sm text-muted-foreground">
                      <span className="font-mono text-xs">{l.partNumber}</span> · {formatQty(l.left, l.unit)} on the way
                    </p>
                  </div>
                  <div className="flex flex-col gap-1">
                    <input type="hidden" {...register(`lines.${i}.lineId`)} />
                    <Input
                      {...register(`lines.${i}.quantity`, { onChange: () => clearErrors(`lines.${i}.quantity`) })}
                      aria-label={`${copy.column}, ${l.name}`}
                      aria-invalid={e ? true : undefined}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      className="text-right tabular-nums"
                    />
                    {e?.message && <p className="text-sm text-destructive">{e.message}</p>}
                  </div>
                </li>
              );
            })}
          </ul>
          <FormField label={kind === "write_off" ? "Reason" : "Note"} required={kind === "write_off"} error={errors.reason?.message}>
            {(p) => <Input {...p} {...register("reason")} maxLength={300} placeholder={kind === "write_off" ? "Bottle broke in the van" : kind === "receive" ? "One box missing" : "Shop was closed"} />}
          </FormField>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
        </form>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">Not Now</Button>
          </DialogClose>
          <Button type="submit" form="settle-form" variant={kind === "write_off" ? "destructive" : "default"} disabled={pending}>
            {pending ? "Saving…" : copy.go}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
