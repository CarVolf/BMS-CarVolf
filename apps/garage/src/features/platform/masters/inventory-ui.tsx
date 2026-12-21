"use client";

import { useMemo, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Package, Plus, X } from "lucide-react";
import { columnHelper, DataTable, type Columns } from "@/components/data-table/data-table";
import { ComboboxInput, FormCombobox, FormSelect } from "@/components/forms/fields";
import { FormField } from "@/components/forms/form-field";
import { EmptyState } from "@/components/layout/empty-state";
import { StatusBadge } from "@/components/carvolf/status-badge";
import { ClearFiltersButton } from "@/components/data-table/clear-filters";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Switch } from "@bms-carvolf/ui/switch";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { Presence } from "@bms-carvolf/ui/presence";
import { PresenceFor } from "@bms-carvolf/ui/presence-for";
import { formatNumber, formatPricePaise } from "@bms-carvolf/utils/format";
import { activeState } from "@bms-carvolf/core/config/status";
import { unitName } from "@bms-carvolf/core/lib/quantity";
import { deleteInventoryItem, saveInventoryItem } from "@bms-carvolf/core/features/platform/masters/inventory-actions";
import type { InventoryFormOptions, InventoryItemRow } from "@bms-carvolf/core/features/platform/masters/inventory-queries";
import { partNameWithModels } from "@bms-carvolf/core/features/inventory/parts/part-name";
import { formatRate, GST_RATES, INVENTORY_TYPES, INVENTORY_UNITS, inventoryItemSchema, type InventoryItemInput } from "@bms-carvolf/core/features/platform/masters/schemas";
import { DeleteDialog, RowActions, useEditing, useSave } from "./ui-kit";

export const INVENTORY_TYPE_LABELS: Record<(typeof INVENTORY_TYPES)[number], string> = {
  part: "Part",
  consumable: "Consumable",
  tool: "Tool",
  other: "Other",
};

const TYPE_OPTIONS = INVENTORY_TYPES.map((t) => ({ value: t, label: INVENTORY_TYPE_LABELS[t] }));
const UNIT_OPTIONS = INVENTORY_UNITS.map((u) => ({ value: u, label: unitName(u) }));
const RATE_OPTIONS = GST_RATES.map((bp) => ({ value: String(bp), label: formatRate(bp) }));
const rupeesInput = (p: number | null) => (p == null ? "" : (p / 100).toFixed(2).replace(/\.00$/, ""));

function toInput(row: InventoryItemRow | null): InventoryItemInput {
  if (!row) {
    return {
      partNumber: "",
      name: "",
      type: "part",
      categoryId: "",
      brandId: "",
      unit: "nos",
      hsnCode: "",
      taxRate: "1800",
      mrp: "",
      sellingPrice: "",
      isUniversal: false,
      modelIds: [],
      isActive: true,
      description: "",
    };
  }
  return {
    partNumber: row.partNumber,
    name: row.name,
    type: row.type,
    categoryId: row.categoryId ?? "",
    brandId: row.brandId ?? "",
    unit: (INVENTORY_UNITS as readonly string[]).includes(row.unit) ? (row.unit as InventoryItemInput["unit"]) : "nos",
    hsnCode: row.hsnCode ?? "",
    taxRate: String(row.taxRate),
    mrp: rupeesInput(row.mrp),
    sellingPrice: rupeesInput(row.sellingPrice),
    isUniversal: row.isUniversal,
    modelIds: row.modelIds,
    isActive: row.isActive,
    description: row.description ?? "",
  };
}

function ItemDialog({ row, options, open, onClose }: { row: InventoryItemRow | null; options: InventoryFormOptions; open: boolean; onClose: () => void }) {
  const { register, handleSubmit, control, formState, setError, setValue, getValues } = useForm<InventoryItemInput>({
    resolver: zodResolver(inventoryItemSchema, undefined, { raw: true }) as never,
    defaultValues: toInput(row),
  });
  const e = formState.errors;
  const { pending, run } = useSave(setError, onClose);
  // Long form: a sheet that scrolls, guarded against losing unsaved edits.
  const unsaved = useUnsavedChanges(open && formState.isDirty && !pending);
  const close = unsaved.guardOpenChange((o: boolean) => !o && onClose());
  const isUniversal = useWatch({ control, name: "isUniversal" });
  const modelIds = useWatch({ control, name: "modelIds" });
  const modelLabel = useMemo(() => new Map(options.models.map((m) => [m.id, m.label])), [options.models]);
  const name = useWatch({ control, name: "name" });
  const knownLabels = useMemo(() => new Set(modelLabel.values()), [modelLabel]);
  // The server saves the name with the models it fits; show that name before saving.
  const savedName = partNameWithModels(name ?? "", isUniversal ? [] : modelIds.map((id) => modelLabel.get(id) ?? ""), knownLabels);
  const modelOptions = useMemo(() => options.models.filter((m) => !modelIds.includes(m.id)).map((m) => ({ value: m.id, label: m.label })), [options.models, modelIds]);
  const categoryOptions = useMemo(() => options.categories.map((c) => ({ value: c.id, label: c.name })), [options.categories]);
  const brandOptions = useMemo(() => options.brands.map((b) => ({ value: b.id, label: b.name })), [options.brands]);

  // A picked category fills HSN (when empty) and GST (when not changed by hand).
  const onCategory = (id: string) => {
    const c = options.categories.find((x) => x.id === id);
    if (!c) return;
    if (c.hsnCode && !getValues("hsnCode")) setValue("hsnCode", c.hsnCode, { shouldDirty: true });
    if (c.taxRate != null && !formState.dirtyFields.taxRate) setValue("taxRate", String(c.taxRate), { shouldDirty: true });
  };

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:640px]">
        <SheetHeader>
          <SheetTitle>{row ? `Edit ${row.name}` : "Add Inventory Item"}</SheetTitle>
          <SheetDescription>Garages import this into their own Parts Catalogue, then set their own price and stock. Editing it later doesn&apos;t change their copies.</SheetDescription>
        </SheetHeader>
        <form
          id="inventory-item-form"
          method="post"
          onSubmit={handleSubmit((v) => run(() => saveInventoryItem(row?.id ?? null, v)))}
          className="flex flex-col gap-5 px-6 pb-6"
          noValidate
        >
      <FormField label="Part Name" required error={e.name?.message} help={name?.trim() && savedName !== name.trim() ? `Saved as ${savedName}` : undefined}>
        {(p) => <Input {...p} {...register("name")} placeholder="Brake pads, front" autoComplete="off" />}
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Part Number"
          required={Boolean(row)}
          error={e.partNumber?.message}
          help={row ? undefined : "Enter the OEM number if you have one. Left empty, it's numbered from the category, like CV-FIL-001."}
        >
          {(p) => (
            <Input
              {...p}
              {...register("partNumber")}
              placeholder={row ? "BOS-0986AF0134" : "Numbered automatically"}
              autoComplete="off"
              className="font-mono uppercase placeholder:font-sans placeholder:normal-case"
            />
          )}
        </FormField>
        <FormField label="Type" required error={e.type?.message}>
          {(p) => <FormSelect {...p} control={control} name="type" options={TYPE_OPTIONS} />}
        </FormField>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Category" error={e.categoryId?.message}>
          {(p) => (
            <Controller
              control={control}
              name="categoryId"
              render={({ field }) => (
                <ComboboxInput
                  {...p}
                  value={field.value ?? ""}
                  onChange={(id) => {
                    field.onChange(id ?? "");
                    if (id) onCategory(id);
                  }}
                  options={categoryOptions}
                  placeholder="Brake System"
                />
              )}
            />
          )}
        </FormField>
        <FormField label="Brand" error={e.brandId?.message}>
          {(p) => <FormCombobox {...p} control={control} name="brandId" options={brandOptions} placeholder="Bosch" />}
        </FormField>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <FormField label="Unit" required error={e.unit?.message}>
          {(p) => <FormSelect {...p} control={control} name="unit" options={UNIT_OPTIONS} />}
        </FormField>
        <FormField label="HSN" error={e.hsnCode?.message}>
          {(p) => <Input {...p} {...register("hsnCode")} inputMode="numeric" maxLength={8} placeholder="8708" className="font-mono" />}
        </FormField>
        <FormField label="GST Rate" required error={e.taxRate?.message}>
          {(p) => <FormSelect {...p} control={control} name="taxRate" options={RATE_OPTIONS} />}
        </FormField>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="MRP (₹)" error={e.mrp?.message}>
          {(p) => <Input {...p} {...register("mrp")} inputMode="decimal" placeholder="2450" className="txt-numeric" />}
        </FormField>
        <FormField label="Suggested Price (₹)" help="GST extra. Garages start from it." error={e.sellingPrice?.message}>
          {(p) => <Input {...p} {...register("sellingPrice")} inputMode="decimal" placeholder="2100" className="txt-numeric" />}
        </FormField>
      </div>
      <label className="flex items-center justify-between gap-4 rounded-md border border-border px-3.5 py-3">
        <span>
          <span className="block text-sm font-medium text-foreground">Universal</span>
          <span className="block text-sm text-muted-foreground">Fits any car, e.g. engine oil or wiper fluid.</span>
        </span>
        <Controller
          control={control}
          name="isUniversal"
          render={({ field }) => <Switch checked={field.value} onCheckedChange={(v) => field.onChange(Boolean(v))} aria-label="Universal item" />}
        />
      </label>
      {!isUniversal && (
        <FormField label="Compatible Models" required error={e.modelIds?.message ?? e.modelIds?.root?.message}>
          {(p) => (
            <div className="flex flex-col gap-2">
              <ComboboxInput
                key={modelIds.length}
                {...p}
                value=""
                onChange={(id) => id && setValue("modelIds", [...modelIds, id], { shouldDirty: true, shouldValidate: formState.isSubmitted })}
                options={modelOptions}
                placeholder="Add a model, e.g. Maruti Swift"
              />
              {modelIds.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label="Selected models">
                  {modelIds.map((id) => (
                    <li key={id} className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-muted pr-1 pl-2.5 text-sm text-foreground">
                      {modelLabel.get(id) ?? "Unknown model"}
                      <button
                        type="button"
                        aria-label={`Remove ${modelLabel.get(id) ?? "model"}`}
                        className="inline-flex size-5 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                        onClick={() => setValue("modelIds", modelIds.filter((m) => m !== id), { shouldDirty: true })}
                      >
                        <X className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </FormField>
      )}
      <FormField label="Description" error={e.description?.message}>
        {(p) => <Textarea {...p} {...register("description")} rows={2} placeholder="Ceramic, low dust. Set of 4." />}
      </FormField>
      <label className="flex items-center justify-between gap-4 rounded-md border border-border px-3.5 py-3">
        <span>
          <span className="block text-sm font-medium text-foreground">Active</span>
          <span className="block text-sm text-muted-foreground">Inactive items are hidden from garages&apos; import list.</span>
        </span>
        <Controller
          control={control}
          name="isActive"
          render={({ field }) => <Switch checked={field.value} onCheckedChange={(v) => field.onChange(Boolean(v))} aria-label="Active" />}
        />
      </label>
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" form="inventory-item-form" disabled={pending}>
            {pending ? "Saving…" : row ? "Save Item" : "Add Item"}
          </Button>
        </SheetFooter>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}

export function AddInventoryItemButton({ options }: { options: InventoryFormOptions }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus />
        Add Item
      </Button>
      <Presence open={open}>{(o) => <ItemDialog row={null} options={options} open={o} onClose={() => setOpen(false)} />}</Presence>
    </>
  );
}

const col = columnHelper<InventoryItemRow>();

export function InventoryItemsTable({ rows, options, filtered }: { rows: InventoryItemRow[]; options: InventoryFormOptions; filtered: boolean }) {
  const { editing, setEditing, removing, setRemoving } = useEditing<InventoryItemRow>();
  const columns = useMemo<Columns<InventoryItemRow>>(
    () => [
      col.accessor("partNumber", { header: "Part Number", cell: ({ row }) => <span className="font-mono text-sm">{row.original.partNumber}</span> }),
      col.accessor("name", {
        header: "Item",
        cell: ({ row }) => (
          <span className="flex flex-col">
            <span className="text-sm font-medium">{row.original.name}</span>
            <span className="text-sm text-muted-foreground">
              {INVENTORY_TYPE_LABELS[row.original.type]} · {unitName(row.original.unit)}
              {row.original.isUniversal ? " · Universal" : ` · ${formatNumber(row.original.modelIds.length)} ${row.original.modelIds.length === 1 ? "model" : "models"}`}
            </span>
          </span>
        ),
      }),
      col.accessor("category", { header: "Category", cell: ({ row }) => row.original.category ?? "—" }),
      col.accessor("brand", { header: "Brand", cell: ({ row }) => row.original.brand ?? "—" }),
      col.accessor("taxRate", { header: "HSN · GST", cell: ({ row }) => <span className="font-mono">{row.original.hsnCode ?? "—"} · {formatRate(row.original.taxRate)}</span> }),
      col.accessor("mrp", { header: "MRP", cell: ({ row }) => <span className="txt-numeric">{row.original.mrp == null ? "—" : formatPricePaise(row.original.mrp)}</span> }),
      col.accessor("garages", { header: "Garages", cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{formatNumber(row.original.garages)}</span> }),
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
            onDelete={() =>
              setRemoving(
                row.original.garages > 0
                  ? {
                      id: row.original.id,
                      label: row.original.name,
                      blocked: `${formatNumber(row.original.garages)} ${row.original.garages === 1 ? "garage" : "garages"} imported it. Set it to Inactive instead.`,
                    }
                  : { id: row.original.id, label: row.original.name },
              )
            }
          />
        ),
      }),
    ],
    [setEditing, setRemoving],
  );
  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        caption="Inventory Master items"
        meta={{
          partNumber: { sortKey: "number" },
          name: { sortKey: "name" },
          category: { sortKey: "category" },
          brand: { sortKey: "brand" },
          mrp: { sortKey: "mrp", align: "right" },
          garages: { sortKey: "garages", align: "right" },
          actions: { className: "w-24" },
        }}
        empty={
          filtered ? (
            <EmptyState icon={Package} title="No items match" description="Try another part number, name or brand." action={<ClearFiltersButton />} />
          ) : (
            <EmptyState icon={Package} title="No inventory items yet" description="Add standard parts and consumables, such as engine oil 5W-30, for garages to import." />
          )
        }
      />
      <PresenceFor value={editing}>{(row, o) => <ItemDialog row={row === "new" ? null : row} options={options} open={o} onClose={() => setEditing(null)} />}</PresenceFor>
      <DeleteDialog target={removing} noun="item" description="No garage has imported it. This can't be undone." onClose={() => setRemoving(null)} action={deleteInventoryItem} />
    </>
  );
}
