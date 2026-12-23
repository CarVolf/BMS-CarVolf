"use client";

import { useMemo, useState } from "react";
import { Controller, useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, ShieldCheck, Trash2 } from "lucide-react";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { FormField } from "@/components/forms/form-field";
import { FormSelect } from "@/components/forms/fields";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { Presence } from "@bms-carvolf/ui/presence";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { Switch } from "@bms-carvolf/ui/switch";
import { formatNumber } from "@bms-carvolf/utils/format";
import { activeState } from "@bms-carvolf/core/config/status";
import { deleteInsurer, saveInsurer } from "@bms-carvolf/core/features/platform/masters/insurer-actions";
import type { InsurerRow } from "@bms-carvolf/core/features/platform/masters/insurer-queries";
import { INSURER_KIND_LABELS, INSURER_KINDS, insurerSchema, type InsurerInput } from "@bms-carvolf/core/features/platform/masters/schemas";
import { DeleteDialog, FormDialog, RowActions, useEditing, useSave } from "./ui-kit";

const KIND_OPTIONS = INSURER_KINDS.map((value) => ({ value, label: INSURER_KIND_LABELS[value] }));

function InsurerDialog({ row, open, onClose }: { row: InsurerRow | null; open: boolean; onClose: () => void }) {
  const { control, register, handleSubmit, formState, setError } = useForm<InsurerInput>({
    resolver: zodResolver(insurerSchema, undefined, { raw: true }) as never,
    defaultValues: { name: row?.name ?? "", kind: row?.kind ?? "insurer", isActive: row?.isActive ?? true, offices: row?.offices.map((o) => ({ gstin: o.gstin, address: o.address ?? "" })) ?? [] },
  });
  const { fields, append, remove } = useFieldArray({ control, name: "offices" });
  const { pending, run } = useSave(setError, onClose);
  const e = formState.errors;
  const officesError = e.offices?.message ?? e.offices?.root?.message;
  return (
    <FormDialog
      wide
      title={row ? `Edit ${row.name}` : "Add Insurer"}
      description="Garages with Body Shop choose from this list on a claim."
      formId="insurer-form"
      submitLabel={row ? "Save Insurer" : "Add Insurer"}
      pending={pending}
      open={open}
      onClose={onClose}
      onSubmit={handleSubmit((v) => run(() => saveInsurer(row?.id ?? null, v)))}
    >
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_140px]">
        <FormField label="Name" required error={e.name?.message}>
          {(p) => <Input {...p} {...register("name")} autoComplete="off" />}
        </FormField>
        <FormField label="Type" required error={e.kind?.message}>
          {(p) => <FormSelect {...p} control={control} name="kind" options={KIND_OPTIONS} />}
        </FormField>
      </div>
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">GST Registrations</legend>
        <p className="text-sm text-muted-foreground">One per state. An invoice goes to the registration of the state it is billed in.</p>
        <ul className="flex max-h-72 flex-col gap-3 overflow-y-auto">
          {fields.map((f, i) => (
            <li key={f.id} className="flex items-start gap-2">
              <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[200px_minmax(0,1fr)]">
                <FormField label={`GSTIN, registration ${i + 1}`} hideLabel error={e.offices?.[i]?.gstin?.message}>
                  {(p) => <Input {...p} {...register(`offices.${i}.gstin`)} className="font-mono uppercase" placeholder="GSTIN" autoComplete="off" />}
                </FormField>
                <FormField label={`Billing address, registration ${i + 1}`} hideLabel error={e.offices?.[i]?.address?.message}>
                  {(p) => <Input {...p} {...register(`offices.${i}.address`)} placeholder="Billing address" autoComplete="off" />}
                </FormField>
              </div>
              <Button type="button" variant="ghost" size="icon-sm" className="mt-1" aria-label={`Remove registration ${i + 1}`} onClick={() => remove(i)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
        {officesError && (
          <p role="alert" className="text-sm text-destructive">
            {officesError}
          </p>
        )}
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => append({ gstin: "", address: "" })}>
          <Plus />
          Add Registration
        </Button>
      </fieldset>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="insurer-active">Offered to garages</Label>
        <Controller control={control} name="isActive" render={({ field }) => <Switch id="insurer-active" checked={field.value} onCheckedChange={(v) => field.onChange(Boolean(v))} />} />
      </div>
    </FormDialog>
  );
}

export function AddInsurerButton() {
  const [open, setOpen] = useState(false);
  // A new form each time. Reopened while the last one still fades out, it would keep that insurer's GSTINs.
  const [turn, setTurn] = useState(0);
  return (
    <>
      <Button onClick={() => (setTurn((n) => n + 1), setOpen(true))}>
        <Plus />
        Add Insurer
      </Button>
      <Presence open={open}>{(o) => <InsurerDialog key={turn} row={null} open={o} onClose={() => setOpen(false)} />}</Presence>
    </>
  );
}

const col = columnHelper<InsurerRow>();

/** Everyone with the Insurers area edits; only a Super Admin deletes. */
export function InsurersTable({ rows, canDelete }: { rows: InsurerRow[]; canDelete: boolean }) {
  const { editing, setEditing, removing, setRemoving } = useEditing<InsurerRow>();
  const columns = useMemo<Columns<InsurerRow>>(
    () => [
      col.accessor("name", { header: "Name", cell: ({ row }) => <span className="text-sm font-medium">{row.original.name}</span> }),
      col.accessor("kind", { header: "Type", cell: ({ row }) => INSURER_KIND_LABELS[row.original.kind] }),
      col.accessor("offices", {
        header: "GST Registrations",
        cell: ({ row }) => (row.original.offices.length ? <span className="text-sm whitespace-normal">{row.original.offices.map((o) => o.stateName).join(", ")}</span> : <span className="text-muted-foreground">{row.original.kind === "tpa" ? "—" : "None yet, so it can't be billed"}</span>),
      }),
      col.accessor("used", { header: "In Use", cell: ({ row }) => <span className="text-muted-foreground tabular-nums">{formatNumber(row.original.used)}</span> }),
      col.accessor("isActive", {
        header: "Status",
        cell: ({ row }) => {
          const s = activeState[row.original.isActive ? "active" : "inactive"];
          return <StatusBadge tone={s.color}>{s.label}</StatusBadge>;
        },
      }),
      col.display({
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => (
          <RowActions
            label={row.original.name}
            onEdit={() => setEditing(row.original)}
            onDelete={
              canDelete
                ? () =>
                    setRemoving({
                      id: row.original.id,
                      label: row.original.name,
                      ...(row.original.used ? { blocked: "Claims, invoices or payments name it, so it stays. Set it to Inactive instead.", final: true } : { description: "No garage has used it. This can't be undone." }),
                    })
                : undefined
            }
          />
        ),
      }),
    ],
    [canDelete, setEditing, setRemoving],
  );
  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption="Insurers"
        meta={{ used: { align: "right" }, actions: { className: "w-24" } }}
        empty={<EmptyState icon={ShieldCheck} title="No insurers yet" description="Add the insurers and TPAs body shops deal with, with their GST registration in each state." />}
      />
      <PresenceFor value={editing}>{(row, o) => <InsurerDialog row={row === "new" ? null : row} open={o} onClose={() => setEditing(null)} />}</PresenceFor>
      <DeleteDialog target={removing} noun="insurer" description="This can't be undone." onClose={() => setRemoving(null)} action={deleteInsurer} />
    </>
  );
}
