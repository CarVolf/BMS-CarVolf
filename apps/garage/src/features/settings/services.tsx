"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Pencil, Plus, Trash2, Wrench, X } from "lucide-react";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { FormCombobox, FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { DeleteDialog, FormDialog, RowActions, useSave, type RemoveTarget } from "@/features/platform/masters/ui-kit";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { Switch } from "@bms-carvolf/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@bms-carvolf/ui/table";
import { formatDuration, formatINR } from "@bms-carvolf/utils/format";
import { switchState } from "@bms-carvolf/core/config/status";
import { formatRateBp, TAX_RATE_OPTIONS } from "@bms-carvolf/core/features/settings/settings-schemas";
import { paiseToRupeesInput } from "@bms-carvolf/core/features/platform/masters/schemas";
import { deleteGarageService, deleteServiceCategory, renameServiceCategory, saveGarageService, setGarageServiceActive } from "@bms-carvolf/core/features/services/actions";
import { CAR_SIZE_LABELS, CAR_SIZES, type CarSize, type SizePrices } from "@bms-carvolf/core/features/services/car-size";
import { fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import type { OwnServiceRow, ServicePartOption } from "@bms-carvolf/core/features/services/queries";
import { garageServiceSchema, renameCategorySchema, timeForForm, toMinutes, type GarageServiceInput, type RenameCategoryInput } from "@bms-carvolf/core/features/services/schemas";

/* Settings → Services: the garage's own services by category (packages/core/src/features/services). */

const NO_CATEGORY = "Other Services";
const GST_OPTIONS = TAX_RATE_OPTIONS.map((bp) => ({ value: String(bp), label: formatRateBp(bp) }));
const TIME_UNIT_OPTIONS = [
  { value: "min", label: "Minutes" },
  { value: "hr", label: "Hours" },
];

const sizeInputs = (prices: SizePrices | null) => Object.fromEntries(CAR_SIZES.map((s) => [s, prices?.[s] != null ? paiseToRupeesInput(prices[s]) : ""])) as Record<CarSize, string>;
/** "SUV ₹1,999.00 · Luxury ₹2,499.00": the sizes that differ from the service's price. */
const sizePriceText = (prices: SizePrices) => CAR_SIZES.flatMap((s) => (prices[s] != null ? [`${CAR_SIZE_LABELS[s]} ${formatINR(prices[s] / 100)}`] : [])).join(" · ");

const categoriesOf = (rows: OwnServiceRow[]) => [...new Set(rows.flatMap((r) => (r.category ? [r.category] : [])))].sort((a, b) => a.localeCompare(b));

export function ServicesTable({ rows, all, parts, canEdit, bySize }: { rows: OwnServiceRow[]; all: OwnServiceRow[]; parts: ServicePartOption[]; canEdit: boolean; /** Offer a price per car size. */ bySize: boolean }) {
  const [editing, setEditing] = useState<OwnServiceRow | null>(null);
  const [removing, setRemoving] = useState<RemoveTarget | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removingCategory, setRemovingCategory] = useState<RemoveTarget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const categories = useMemo(() => categoriesOf(all), [all]);
  const groups = useMemo(() => {
    const map = new Map<string | null, OwnServiceRow[]>(categoriesOf(rows).map((c) => [c, []]));
    for (const r of rows) map.set(r.category, [...(map.get(r.category) ?? []), r]);
    return [...map];
  }, [rows]);

  function toggle(row: OwnServiceRow, active: boolean) {
    setBusy(row.id);
    startTransition(async () => {
      const r = await setGarageServiceActive(row.id, active);
      setBusy(null);
      if (!r.ok) {
        toast.error(r.message);
        return;
      }
      toast.success(r.message);
      router.refresh();
    });
  }

  if (all.length === 0) {
    return (
      <EmptyState
        icon={Wrench}
        title="No services yet"
        description={canEdit ? "Add the services your garage offers, with their price and time. They can then be picked on job cards, estimates and invoices." : "A Garage Admin adds the services your garage offers."}
        action={canEdit ? <AddServiceButton categories={[]} parts={parts} bySize={bySize} /> : undefined}
      />
    );
  }
  if (rows.length === 0) return <EmptyState icon={Wrench} title="No services match" description="Try another name, category or SAC, or clear the search." action={<ClearFiltersButton />} />;

  return (
    <>
      <Table label="Services">
        <TableHeader>
          <TableRow>
            <TableHead>Service</TableHead>
            <TableHead className="text-right">Time</TableHead>
            <TableHead className="text-right">Price</TableHead>
            <TableHead className="text-right">GST</TableHead>
            <TableHead>Status</TableHead>
            {canEdit && (
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        {groups.map(([category, services]) => (
          <TableBody key={category ?? ""}>
            <TableRow className="bg-background hover:bg-background">
              <th scope="colgroup" colSpan={5} className="py-2 pr-4 pl-6 text-left text-sm font-medium text-muted-foreground">
                {category ?? NO_CATEGORY} <span className="font-normal tabular-nums">· {services.length}</span>
              </th>
              {canEdit && (
                <TableCell className="py-1">
                  {category && (
                    <div className="flex justify-end gap-0.5">
                      <Button size="icon-sm" variant="ghost" aria-label={`Rename category ${category}`} onClick={() => setRenaming(category)}>
                        <Pencil />
                      </Button>
                      <Button size="icon-sm" variant="ghost" aria-label={`Delete category ${category}`} onClick={() => setRemovingCategory({ id: category, label: category })}>
                        <Trash2 />
                      </Button>
                    </div>
                  )}
                </TableCell>
              )}
            </TableRow>
            {services.map((s) => (
              <TableRow key={s.id}>
                <TableCell>
                  {s.name}
                  {(s.sacCode || s.parts.length > 0) && (
                    <div className="text-xs text-muted-foreground">
                      {s.sacCode && <>SAC <span className="font-mono">{s.sacCode}</span></>}
                      {s.sacCode && s.parts.length > 0 && " · "}
                      {s.parts.length > 0 && `${s.parts.length} ${s.parts.length === 1 ? "part" : "parts"}`}
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatDuration(s.minutes)}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">
                  {formatINR(s.price / 100)}
                  {s.sizePrices && <div className="text-xs text-muted-foreground">{sizePriceText(s.sizePrices)}</div>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{formatRateBp(s.taxRate)}</TableCell>
                <TableCell>
                  {canEdit ? (
                    <Switch checked={s.isActive} disabled={busy === s.id} onCheckedChange={(v) => toggle(s, v)} aria-label={`${s.name}: ${s.isActive ? "on" : "off"}`} />
                  ) : (
                    <StatusBadge tone={switchState[s.isActive ? "on" : "off"].color}>{switchState[s.isActive ? "on" : "off"].label}</StatusBadge>
                  )}
                </TableCell>
                {canEdit && (
                  <TableCell className="py-1.5">
                    <RowActions label={s.name} onEdit={() => setEditing(s)} onDelete={() => setRemoving({ id: s.id, label: s.name })} />
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        ))}
      </Table>

      <PresenceFor value={editing}>{(row, o) => <ServiceDialog row={row} categories={categories} parts={parts} bySize={bySize} open={o} onClose={() => setEditing(null)} />}</PresenceFor>
      <PresenceFor value={renaming}>{(name, o) => <RenameCategoryDialog name={name} open={o} onClose={() => setRenaming(null)} />}</PresenceFor>
      <DeleteDialog
        target={removing}
        noun="service"
        description="It leaves this list and can't be picked any more. Job cards, estimates and invoices that use it stay as they are."
        onClose={() => setRemoving(null)}
        action={(id) => deleteGarageService(id)}
      />
      <DeleteDialog
        target={removingCategory}
        noun="category"
        description={`Its services stay, under ${NO_CATEGORY}.`}
        onClose={() => setRemovingCategory(null)}
        action={(name) => deleteServiceCategory(name)}
      />
    </>
  );
}

export function AddServiceButton({ categories, parts, bySize }: { categories: string[]; parts: ServicePartOption[]; bySize: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus />
        Add Service
      </Button>
      <PresenceFor value={open ? "new" : null}>{(_, o) => <ServiceDialog row={null} categories={categories} parts={parts} bySize={bySize} open={o} onClose={() => setOpen(false)} />}</PresenceFor>
    </>
  );
}

function ServiceDialog({ row, categories, parts, bySize, open, onClose }: { row: OwnServiceRow | null; categories: string[]; parts: ServicePartOption[]; bySize: boolean; open: boolean; onClose: () => void }) {
  const { register, handleSubmit, control, formState, setError, setValue } = useForm<GarageServiceInput>({
    resolver: zodResolver(garageServiceSchema, undefined, { raw: true }) as never,
    defaultValues: row
      ? { name: row.name, category: row.category ?? "", sacCode: row.sacCode ?? "", price: paiseToRupeesInput(row.price), ...timeForForm(row.minutes), taxRate: String(row.taxRate), isActive: row.isActive, ...(bySize && { sizePrices: sizeInputs(row.sizePrices) }), parts: row.parts.map((p) => ({ partId: p.partId, quantity: fromMilli(toMilli(p.quantity)).replace(/\.?0+$/, "") })) }
      : { name: "", category: "", sacCode: "9987", price: "", minutes: "", timeUnit: "min", taxRate: "1800", isActive: true, ...(bySize && { sizePrices: sizeInputs(null) }), parts: [] },
  });
  const partRows = useFieldArray({ control, name: "parts" });
  const partOptions = useMemo(() => parts.map((p) => ({ value: p.id, label: p.name, group: p.category || "Other Parts", sub: `${p.partNumber} · ${p.unit}` })), [parts]);
  const e = formState.errors;
  const { pending, run } = useSave(setError, onClose);
  const [typed, unit, category, basePrice] = useWatch({ control, name: ["minutes", "timeUnit", "category", "price"] });
  const total = toMinutes(typed ?? "", unit ?? "min");
  // A category typed here isn't in the garage's list until the service is saved.
  const categoryOptions = useMemo(() => [...new Set([...categories, ...(category ? [category] : [])])].map((c) => ({ value: c, label: c })), [categories, category]);
  return (
    <FormDialog
      wide
      title={row ? `Edit ${row.name}` : "Add Service"}
      description={row ? "Job cards, estimates and invoices already made keep their price." : undefined}
      formId="garage-service-form"
      submitLabel={row ? "Save Service" : "Add Service"}
      pending={pending}
      open={open}
      onClose={onClose}
      onSubmit={handleSubmit((v) => run(() => saveGarageService(row?.id ?? null, v)))}
    >
      <FormField label="Service Name" required error={e.name?.message}>
        {(p) => <Input {...p} {...register("name")} placeholder="Brake Pad Replacement, Front" autoComplete="off" />}
      </FormField>
      <FormField label="Category" error={e.category?.message} help="Pick one, or type a new one">
        {(p) => (
          <FormCombobox
            {...p}
            control={control}
            name="category"
            options={categoryOptions}
            onCreate={(text) => setValue("category", text, { shouldDirty: true, shouldValidate: true })}
            placeholder="Mechanical"
            emptyText="Type a name to add a category."
          />
        )}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Price (₹)" required error={e.price?.message} help={bySize ? "Before GST. Used for any size left blank below" : "Before GST"}>
          {(p) => <Input {...p} {...register("price")} inputMode="decimal" placeholder="1499" className="tabular-nums" />}
        </FormField>
        <FormField label="Time" required error={e.minutes?.message} help={total && total >= 60 && !(unit === "hr" && total % 60 === 0) ? `= ${formatDuration(total)}` : undefined}>
          {(p) => (
            <div className="flex gap-2">
              <Input {...p} {...register("minutes")} inputMode="decimal" placeholder={unit === "hr" ? "1.5" : "45"} className="min-w-0 flex-1 tabular-nums" />
              <div className="w-32 shrink-0">
                <FormSelect control={control} name="timeUnit" options={TIME_UNIT_OPTIONS} aria-label="Time unit" />
              </div>
            </div>
          )}
        </FormField>
        <FormField label="SAC" error={e.sacCode?.message}>
          {(p) => <Input {...p} {...register("sacCode")} inputMode="numeric" maxLength={8} placeholder="9987" className="font-mono" />}
        </FormField>
        <FormField label="GST Rate" required error={e.taxRate?.message}>
          {(p) => <FormSelect {...p} control={control} name="taxRate" options={GST_OPTIONS} />}
        </FormField>
      </div>
      {bySize && (
        <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-4">
          <legend className="px-1 text-sm font-medium">Price by Car Size (₹)</legend>
          <p className="-mt-1 text-xs text-muted-foreground">Before GST. The car&apos;s size is suggested from its model and can be changed on the job card.</p>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {CAR_SIZES.map((size) => (
              <FormField key={size} label={CAR_SIZE_LABELS[size]} error={e.sizePrices?.[size]?.message}>
                {(p) => <Input {...p} {...register(`sizePrices.${size}`)} inputMode="decimal" placeholder={basePrice || "1499"} className="tabular-nums" />}
              </FormField>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-4">
        <legend className="px-1 text-sm font-medium">Parts for This Service</legend>
        <p className="-mt-1 text-xs text-muted-foreground">Added with the service on a job card, at their selling price. Any of them can be left out or removed there.</p>
        {partRows.fields.map((f, i) => (
          <div key={f.id} className="grid grid-cols-[minmax(0,1fr)_5.5rem_auto] items-start gap-2">
            <FormField label={`Part ${i + 1}`} hideLabel error={e.parts?.[i]?.partId?.message}>
              {(p) => <FormCombobox {...p} control={control} name={`parts.${i}.partId`} options={partOptions} searchFirst placeholder="Search part no. or name" emptyText="No part matches. Add it in Inventory first." />}
            </FormField>
            <FormField label={`Quantity of part ${i + 1}`} hideLabel error={e.parts?.[i]?.quantity?.message}>
              {(p) => <Input {...p} {...register(`parts.${i}.quantity`)} inputMode="decimal" placeholder="Qty" className="tabular-nums" />}
            </FormField>
            <Button type="button" variant="ghost" size="icon-sm" className="mt-1" aria-label={`Remove part ${i + 1}`} onClick={() => partRows.remove(i)}>
              <X />
            </Button>
          </div>
        ))}
        {e.parts?.message && <p className="text-sm text-destructive">{e.parts.message}</p>}
        <Button type="button" variant="outline" size="sm" className="self-start" disabled={parts.length === 0} onClick={() => partRows.append({ partId: "", quantity: "1" })}>
          <Plus />
          Add Part
        </Button>
        {parts.length === 0 && <p className="text-xs text-muted-foreground">Add parts in Inventory first.</p>}
      </fieldset>
    </FormDialog>
  );
}

function RenameCategoryDialog({ name, open, onClose }: { name: string; open: boolean; onClose: () => void }) {
  const { register, handleSubmit, formState, setError } = useForm<RenameCategoryInput>({
    resolver: zodResolver(renameCategorySchema, undefined, { raw: true }) as never,
    defaultValues: { from: name, to: name },
  });
  const { pending, run } = useSave(setError, onClose);
  return (
    <FormDialog
      title={`Rename ${name}`}
      formId="service-category-form"
      submitLabel="Save Category"
      pending={pending}
      open={open}
      onClose={onClose}
      onSubmit={handleSubmit((v) => run(() => renameServiceCategory(v)))}
    >
      <FormField label="Name" required error={formState.errors.to?.message}>
        {(p) => <Input {...p} {...register("to")} autoComplete="off" />}
      </FormField>
    </FormDialog>
  );
}
