"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Ban, Check, Send, Undo2 } from "lucide-react";
import { FormField } from "@/components/forms/form-field";
import { Button } from "@bms-carvolf/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@bms-carvolf/ui/dialog";
import { Presence } from "@bms-carvolf/ui/presence";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { approveCountAction, cancelCountAction, sendBackCountAction, submitCountAction } from "@bms-carvolf/core/features/inventory/stock-counts/actions";
import type { CountStatus } from "@bms-carvolf/core/features/inventory/stock-counts/schemas";
import { formatNumber } from "@bms-carvolf/utils/format";

type Props = {
  countId: string;
  number: string;
  status: CountStatus;
  /** Submitting is the garage's sign-off, and CarVolf applies it: no Approve here. */
  opening: boolean;
  totals: { counted: number; left: number; more: number; fewer: number };
  /** Job cards that would wait for parts again, and parts that must be counted again first. */
  impact: { cards: string[]; recount: number } | null;
  can: { edit: boolean; approve: boolean };
};
type Step = "submit" | "cancel" | "sendBack" | "approve";

const parts = (n: number) => `${formatNumber(n)} ${n === 1 ? "part" : "parts"}`;

/** Buttons by state. Counting: Cancel · Submit. Awaiting approval: Cancel · Send Back · Approve, the last two for approvers. */
export function CountActions({ countId, number, status, opening, totals, impact, can }: Props) {
  const router = useRouter();
  const [step, setStep] = useState<Step | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function open(next: Step) {
    setError(null);
    setReason("");
    setStep(next);
    // Others may have entered parts since this page loaded: the dialog shows today's figures.
    if (next === "submit" || next === "approve") router.refresh();
  }

  function run(action: () => Promise<{ ok: boolean; message?: string; fieldErrors?: Record<string, string[]> }>) {
    startTransition(async () => {
      const r = await action();
      if (!r.ok) {
        setError(r.fieldErrors?.reason?.[0] ?? r.message ?? "Couldn't update the count.");
        return;
      }
      toast.success(r.message);
      setStep(null);
      router.refresh();
    });
  }

  const changes = totals.more + totals.fewer;
  const blocked = (impact?.recount ?? 0) > 0;
  const copy: Record<Step, { title: string; body: React.ReactNode; keep: string; go: string; danger?: boolean; action: () => ReturnType<typeof submitCountAction> }> = {
    submit: {
      title: `Submit ${number}?`,
      body: opening
        ? `${parts(totals.counted)} counted.${totals.left ? ` ${parts(totals.left)} not counted: they start at zero.` : ""} These become your starting stock when CarVolf turns on Track Inventory.`
        : `${parts(totals.counted)} counted.${totals.left ? ` ${parts(totals.left)} not counted: their stock stays as it is.` : ""} Nothing more can be entered unless it is sent back.`,
      keep: "Keep Counting",
      go: "Submit Count",
      action: () => submitCountAction(countId),
    },
    cancel: {
      title: `Cancel ${number}?`,
      body: "Stock stays as it is. The figures entered stay on record, but can't be used.",
      keep: "Keep Count",
      go: "Cancel Count",
      danger: true,
      action: () => cancelCountAction(countId),
    },
    sendBack: {
      title: `Send ${number} back?`,
      body: "It opens for counting again, with the figures entered so far.",
      keep: "Not Now",
      go: "Send Back",
      action: () => sendBackCountAction(countId, { reason }),
    },
    approve: {
      title: `Approve ${number}?`,
      body: (
        <>
          {changes === 0 ? "Every part counted matches the system. Stock doesn't change." : `Stock changes for ${parts(changes)}: ${formatNumber(totals.more)} up, ${formatNumber(totals.fewer)} down. This can't be undone.`}
          {impact && impact.cards.length > 0 && ` ${impact.cards.join(", ")} ${impact.cards.length === 1 ? "goes" : "go"} back to waiting for parts.`}
        </>
      ),
      keep: "Not Yet",
      go: "Approve Count",
      action: () => approveCountAction(countId),
    },
  };
  const current = step ? copy[step] : null;

  return (
    <>
      {(status === "counting" || status === "submitted") && can.edit && (
        <Button variant="ghost" onClick={() => open("cancel")}>
          <Ban />
          Cancel Count
        </Button>
      )}
      {status === "counting" && can.edit && (!opening || can.approve) && (
        <Button onClick={() => open("submit")}>
          <Send />
          Submit Count
        </Button>
      )}
      {status === "submitted" && can.approve && (
        <>
          <Button variant="outline" onClick={() => open("sendBack")}>
            <Undo2 />
            Send Back
          </Button>
          {!opening && (
            <Button onClick={() => open("approve")} disabled={blocked}>
              <Check />
              Approve Count
            </Button>
          )}
        </>
      )}
      <Presence open={current !== null}>
        {(o) => (
          <Dialog open={o} onOpenChange={(v) => !v && setStep(null)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{current?.title}</DialogTitle>
                <DialogDescription>{current?.body}</DialogDescription>
              </DialogHeader>
              {step === "sendBack" ? (
                <FormField label="What to Count Again" required error={error ?? undefined}>
                  {(p) => <Textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} rows={2} placeholder="Oil filters: check the second rack" />}
                </FormField>
              ) : (
                error && (
                  <p role="alert" className="text-sm text-destructive">
                    {error}
                  </p>
                )
              )}
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="ghost">{current?.keep}</Button>
                </DialogClose>
                <Button variant={current?.danger ? "destructive" : "default"} disabled={pending} onClick={() => current && run(current.action)}>
                  {pending ? "Saving…" : current?.go}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </Presence>
    </>
  );
}
