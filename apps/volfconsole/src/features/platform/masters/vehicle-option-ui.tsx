"use client";

import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ListChecks, Plus } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { FormField } from "@/components/forms/form-field";
import { FormSelect } from "@/components/forms/fields";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Presence } from "@bms-carvolf/ui/presence";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { formatNumber } from "@bms-carvolf/utils/format";
import { masterStatus } from "@bms-carvolf/core/config/status";
import { deleteVehicleOption, saveVehicleOption } from "@bms-carvolf/core/features/platform/masters/vehicle-option-actions";
import type { VehicleOptionRow } from "@bms-carvolf/core/features/platform/masters/vehicle-option-queries";
import { vehicleOptionSchema, type VehicleOptionInput, type VehicleOptionKind } from "@bms-carvolf/core/features/platform/masters/schemas";
import { DeleteDialog, FormDialog, RowActions, useEditing, useSave } from "./ui-kit";

/** Singular noun, placeholder and help per list. */
export const OPTION_COPY: Record<VehicleOptionKind, { one: string; many: string; placeholder: string; usedBy: string }> = {
  fuel: { one: "Fuel Type", many: "fuel types", placeholder: "Hydrogen", usedBy: "vehicles and variants" },
  transmission: { one: "Transmission", many: "transmissions", placeholder: "e-CVT", usedBy: "vehicles and variants" },
  segment: { one: "Segment", many: "segments", placeholder: "Commercial", usedBy: "manufacturers" },
};

const STATUS_OPTIONS = (["active", "inactive"] as const).map((s) => ({ value: s, label: masterStatus[s].label }));

function OptionDialog({ kind, row, open, onClose }: { kind: VehicleOptionKind; row: VehicleOptionRow | null; open: boolean; onClose: () => void }) {
  const copy = OPTION_COPY[kind];
  const { register, handleSubmit, control, formState, setError } = useForm<VehicleOptionInput>({
    resolver: zodResolver(vehicleOptionSchema, undefined, { raw: true }) as never,
    defaultValues: { name: row?.name ?? "", status: row?.status === "inactive" ? "inactive" : "active" },
  });
  const { pending, run } = useSave(setError, onClose);
  return (
    <FormDialog
      title={row ? `Edit ${row.name}` : `Add ${copy.one}`}
      description={row ? `Stored as ${row.code}. A new name shows on every record that uses it.` : `Garages pick it on the vehicle form once it's added.`}
      formId="vehicle-option-form"
      submitLabel={row ? `Save ${copy.one}` : `Add ${copy.one}`}
      pending={pending}
      open={open}
      onClose={onClose}
      onSubmit={handleSubmit((v) => run(() => saveVehicleOption(kind, row?.id ?? null, v)))}
    >
      <FormField label="Name" required error={formState.errors.name?.message}>
        {(p) => <Input {...p} {...register("name")} placeholder={copy.placeholder} autoComplete="off" />}
      </FormField>
      <FormField label="Status" required error={formState.errors.status?.message} help="Inactive entries stay on existing records but aren't offered for new ones.">
        {(p) => <FormSelect {...p} control={control} name="status" options={STATUS_OPTIONS} />}
      </FormField>
    </FormDialog>
  );
}

export function AddVehicleOptionButton({ kind }: { kind: VehicleOptionKind }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus />
        Add {OPTION_COPY[kind].one}
      </Button>
      <Presence open={open}>{(o) => <OptionDialog kind={kind} row={null} open={o} onClose={() => setOpen(false)} />}</Presence>
    </>
  );
}

const col = columnHelper<VehicleOptionRow>();

/** One option list. Edit and delete only for a Super Admin; an option in use can't be deleted. */
export function VehicleOptionsTable({ kind, rows, canEdit }: { kind: VehicleOptionKind; rows: VehicleOptionRow[]; canEdit: boolean }) {
  const copy = OPTION_COPY[kind];
  const { editing, setEditing, removing, setRemoving } = useEditing<VehicleOptionRow>();
  const columns = useMemo<Columns<VehicleOptionRow>>(
    () => [
      col.accessor("name", { header: copy.one, cell: ({ row }) => <span className="text-sm font-medium">{row.original.name}</span> }),
      col.accessor("code", { header: "Code", cell: ({ row }) => <span className="font-mono text-sm text-muted-foreground">{row.original.code}</span> }),
      col.accessor("uses", { header: "Records Using It", cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{formatNumber(row.original.uses)}</span> }),
      col.accessor("status", { header: "Status", cell: ({ row }) => <StatusBadge tone={masterStatus[row.original.status].color}>{masterStatus[row.original.status].label}</StatusBadge> }),
      ...(canEdit
        ? [
            col.display({
              id: "actions",
              header: () => <span className="sr-only">Actions</span>,
              cell: ({ row }) => (
                <RowActions
                  label={row.original.name}
                  onEdit={() => setEditing(row.original)}
                  onDelete={() =>
                    setRemoving(
                      row.original.uses > 0
                        ? {
                            id: row.original.id,
                            label: row.original.name,
                            final: true,
                            blocked: `${formatNumber(row.original.uses)} ${row.original.uses === 1 ? "record uses" : "records use"} it. Set it to Inactive instead; it then stops appearing for new entries.`,
                          }
                        : { id: row.original.id, label: row.original.name, description: `No ${copy.usedBy} use it. This can't be undone.` },
                    )
                  }
                />
              ),
            }),
          ]
        : []),
    ],
    [canEdit, copy, setEditing, setRemoving],
  );
  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption={`${copy.one}s`}
        meta={{ uses: { align: "right" }, actions: { className: "w-24" } }}
        empty={<EmptyState icon={ListChecks} title={`No ${copy.many} yet`} description={`Add the ${copy.many} garages can pick for ${copy.usedBy}.`} />}
      />
      <PresenceFor value={editing}>{(row, o) => <OptionDialog kind={kind} row={row === "new" ? null : row} open={o} onClose={() => setEditing(null)} />}</PresenceFor>
      <DeleteDialog
        target={removing}
        noun={copy.one.toLowerCase()}
        description="This can't be undone."
        onClose={() => setRemoving(null)}
        action={(id) => deleteVehicleOption(kind, id)}
      />
    </>
  );
}
