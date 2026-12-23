"use client";

import { useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { recordDecisionAction } from "@bms-carvolf/core/features/claims/actions";
import { CLAIM_STATUSES, claimDecisionSchema, decisionStatus, type ClaimDecisionInput } from "@bms-carvolf/core/features/claims/schemas";
import { paiseToRupeesInput, parseRupees } from "@bms-carvolf/core/features/payments/schemas";
import { formatINR } from "@bms-carvolf/utils/format";

export type DecisionLine = { lineRef: string; name: string; detail: string | null; taxableAmount: number; approved: number | null; note: string | null };

/** What the insurer approved for each estimate line, before GST. The claim's status follows from the amounts. */
export function DecisionForm({ claimId, estimateId, lines }: { claimId: string; estimateId: string; lines: DecisionLine[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const { control, register, handleSubmit, setError, setValue, formState } = useForm<ClaimDecisionInput>({
    resolver: zodResolver(claimDecisionSchema, undefined, { raw: true }) as never,
    defaultValues: { estimateId, lines: lines.map((l) => ({ lineRef: l.lineRef, approved: l.approved === null ? "" : paiseToRupeesInput(l.approved), note: l.note ?? "" })) },
  });
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(formState.isDirty && !pending);
  const typed = useWatch({ control, name: "lines" }).map((l) => parseRupees(l.approved ?? ""));
  const total = lines.reduce((n, l) => n + l.taxableAmount, 0);
  const approved = typed.reduce<number>((n, a) => n + (a ?? 0), 0);
  const complete = typed.every((a, i) => a !== undefined && a <= lines[i]!.taxableAmount);
  const status = complete ? CLAIM_STATUSES[decisionStatus(lines.map((l, i) => ({ taxableAmount: l.taxableAmount, approved: typed[i]! })))].label : "Enter every amount";
  const fill = (i: number, paise: number) => setValue(`lines.${i}.approved`, paiseToRupeesInput(paise), { shouldDirty: true, shouldValidate: formState.isSubmitted });

  function submit(values: ClaimDecisionInput) {
    const over = values.lines.findIndex((l, i) => (parseRupees(l.approved) ?? 0) > lines[i]!.taxableAmount);
    if (over >= 0) return setError(`lines.${over}.approved`, { message: `No more than ${formatINR(lines[over]!.taxableAmount / 100)}.` }, { shouldFocus: true });
    startTransition(async () => {
      const r = await recordDecisionAction(claimId, values);
      if (!r.ok) {
        for (const [field, messages] of Object.entries(r.fieldErrors ?? {})) setError(field as never, { message: messages[0] });
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      unsaved.markSaved();
      router.push(`/claims/${claimId}`);
    });
  }

  return (
    <>
      <form method="post" noValidate onSubmit={handleSubmit(submit)} className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card className="min-w-0 gap-0 pb-0">
          <CardHeader className="pb-4">
            <CardTitle>Approved by Line</CardTitle>
            <CardAction>
              <Button type="button" size="sm" variant="outline" onClick={() => lines.forEach((l, i) => fill(i, l.taxableAmount))}>
                Approve All in Full
              </Button>
            </CardAction>
          </CardHeader>
          <ul>
            {lines.map((l, i) => (
              <li key={l.lineRef} className="grid gap-3 border-t border-border px-5 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_160px]">
                <div className="min-w-0">
                  <p className="text-sm font-medium break-words">{l.name}</p>
                  {l.detail && <p className="text-xs text-muted-foreground">{l.detail}</p>}
                  <p className="text-xs text-muted-foreground tabular-nums">{formatINR(l.taxableAmount / 100)} before GST</p>
                </div>
                <FormField label="Note" error={errors.lines?.[i]?.note?.message}>
                  {(p) => <Input {...p} {...register(`lines.${i}.note`)} aria-label={`Note for ${l.name}, line ${i + 1}`} autoComplete="off" placeholder="Depreciation on plastic, 50%" />}
                </FormField>
                <FormField label="Approved (₹)" required error={errors.lines?.[i]?.approved?.message}>
                  {(p) => <Input {...p} {...register(`lines.${i}.approved`)} aria-label={`Approved for ${l.name}, line ${i + 1}, in rupees`} inputMode="decimal" autoComplete="off" className="tabular-nums" />}
                </FormField>
                <div className="flex gap-2 sm:col-start-3">
                  <Button type="button" size="sm" variant="ghost" onClick={() => fill(i, l.taxableAmount)} aria-label={`Approve ${l.name}, line ${i + 1}, in full`}>
                    In Full
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => fill(i, 0)} aria-label={`Nothing approved for ${l.name}, line ${i + 1}`}>
                    Nothing
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="lg:sticky lg:top-4">
          <CardHeader>
            <CardTitle>Decision</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <dl className="flex flex-col gap-2 text-sm">
              {(
                [
                  ["Estimate, before GST", total],
                  ["Approved", approved],
                  ["Left for the customer", total - approved],
                ] as const
              ).map(([label, paise]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="tabular-nums">{formatINR(paise / 100)}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-3 border-t border-border pt-2 font-medium">
                <dt>Claim Status</dt>
                <dd>{status}</dd>
              </div>
            </dl>
            <p className="text-xs text-muted-foreground">Enter each amount as the insurer approved it, after depreciation and before GST. Leave the compulsory excess out: it is kept on the claim.</p>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Record Decision"}
            </Button>
            <Button variant="ghost" asChild>
              <Link href={`/claims/${claimId}`}>Cancel</Link>
            </Button>
          </CardContent>
        </Card>
      </form>
      {unsaved.dialog}
    </>
  );
}
