"use client";

import type { Control, FieldErrors, UseFormRegister } from "react-hook-form";
import { FormField } from "@/components/forms/form-field";
import { FormCombobox, FormDatePicker, FormSelect } from "@/components/forms/fields";
import { Input } from "@bms-carvolf/ui/input";
import type { ClaimFormOptions } from "@bms-carvolf/core/features/claims/queries";
import { CLAIM_KINDS, type ClaimDetailsInput } from "@bms-carvolf/core/features/claims/schemas";

const KIND_OPTIONS = Object.entries(CLAIM_KINDS).map(([value, label]) => ({ value, label }));

/** The insurance part of New Claim, of a claim added to a job, and of Edit Claim. */
export function ClaimFields({
  control,
  register,
  errors,
  options,
  billed = false,
  decided = false,
}: {
  control: Control<ClaimDetailsInput>;
  register: UseFormRegister<ClaimDetailsInput>;
  errors: FieldErrors<ClaimDetailsInput>;
  options: ClaimFormOptions;
  /** The job has an invoice: who pays and the excess are fixed. */
  billed?: boolean;
  /** The insurer has decided the claim: it stays theirs. */
  decided?: boolean;
}) {
  const year = new Date().getFullYear();
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      {billed && <p className="text-sm text-muted-foreground sm:col-span-2">The job has an invoice, so the insurer, claim type and excess are fixed.</p>}
      {decided && !billed && <p className="text-sm text-muted-foreground sm:col-span-2">The insurer has decided this claim, so the insurer can&apos;t change.</p>}
      <FormField label="Insurer" required error={errors.insurerId?.message}>
        {(p) => <FormCombobox {...p} control={control} name="insurerId" options={options.insurers} disabled={billed || decided} placeholder="Search insurers" emptyText="No insurer by that name. Ask CarVolf to add it." />}
      </FormField>
      <FormField label="TPA" error={errors.tpaId?.message} help="The company handling the claim for the insurer, if any.">
        {(p) => <FormSelect {...p} control={control} name="tpaId" options={[{ value: "", label: "None" }, ...options.tpas]} />}
      </FormField>
      <FormField label="Claim Type" required error={errors.kind?.message} help="Reimbursement: the customer pays the full bill and claims it back.">
        {(p) => <FormSelect {...p} control={control} name="kind" options={KIND_OPTIONS} disabled={billed} />}
      </FormField>
      <FormField label="Policy Number" required error={errors.policyNo?.message}>
        {(p) => <Input {...p} {...register("policyNo")} autoComplete="off" className="font-mono" />}
      </FormField>
      <FormField label="Insurer's Claim No." error={errors.insurerClaimNo?.message} help="Add it later if the insurer hasn't given one.">
        {(p) => <Input {...p} {...register("insurerClaimNo")} autoComplete="off" className="font-mono" />}
      </FormField>
      <FormField label="Accident Date" required error={errors.accidentOn?.message}>
        {(p) => <FormDatePicker {...p} control={control} name="accidentOn" fromYear={year - 3} toYear={year} />}
      </FormField>
      <FormField label="Compulsory Excess (₹)" required error={errors.excess?.message} help="What the customer pays first, from the policy. 0 if none.">
        {(p) => <Input {...p} {...register("excess")} inputMode="decimal" autoComplete="off" readOnly={billed} className="tabular-nums" />}
      </FormField>
    </div>
  );
}
