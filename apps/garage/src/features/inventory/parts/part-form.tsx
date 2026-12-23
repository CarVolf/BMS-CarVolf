"use client";

import { BATCHES_ENABLED } from "@bms-carvolf/config/inventory";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@bms-carvolf/ui/input-group";
import { ScanPartNumberButton } from "./part-number-scanner";
import { unitName } from "@bms-carvolf/core/lib/quantity";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Input } from "@bms-carvolf/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { Switch } from "@bms-carvolf/ui/switch";
import { Textarea } from "@bms-carvolf/ui/textarea";
import { FormField } from "@/components/forms/form-field";
import { useUnsavedChanges } from "@/components/forms/use-unsaved-changes";
import { ComboboxInput, FormCombobox, FormSelect } from "@/components/forms/fields";
import { createPart, suggestPartNumberFor, updatePart } from "@bms-carvolf/core/features/inventory/parts/actions";
import type { PartFormOptions } from "@bms-carvolf/core/features/inventory/parts/queries";
import { partNameWithModels } from "@bms-carvolf/core/features/inventory/parts/part-name";
import { CUSTOM_BRAND, DEFAULT_MARKUP_PERCENT, PART_TYPE_LABELS, PART_TYPES, PART_UNITS, partSchema, suggestedSellingPrice, TAX_RATES, type PartInput } from "@bms-carvolf/core/features/inventory/parts/schemas";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options: PartFormOptions;
  /** Edit mode when set. */
  partId?: string;
  defaults?: PartInput;
  branchName: string;
  /** Off: the garage doesn't count stock, so reorder, max and opening stock are hidden. */
  trackQuantity?: boolean;
};

const TYPE_OPTIONS = PART_TYPES.map((t) => ({ value: t, label: PART_TYPE_LABELS[t] }));
const UNIT_OPTIONS = PART_UNITS.map((u) => ({ value: u, label: unitName(u) }));
/** A part saved in a unit that's no longer offered (kg) keeps it as an option, so editing doesn't change it. */
const unitOptions = (current: string | undefined) => (current && !UNIT_OPTIONS.some((o) => o.value === current) ? [...UNIT_OPTIONS, { value: current, label: unitName(current) }] : UNIT_OPTIONS);
const TAX_OPTIONS = TAX_RATES.map((r) => ({ value: String(r), label: `${r / 100}%` }));

const EMPTY: PartInput = {
  name: "",
  partNumber: "",
  type: "part",
  categoryId: "",
  brandId: "",
  brandCustom: "",
  isUniversal: false,
  modelIds: [],
  unit: "nos",
  hsnCode: "",
  taxRate: "1800",
  purchasePrice: "",
  sellingPrice: "",
  mrp: "",
  reorderLevel: "",
  maxLevel: "",
  rack: "",
  shelf: "",
  openingStock: "",
  trackBatches: false,
  description: "",
};

function Rupees(props: React.ComponentProps<typeof Input>) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-sm text-muted-foreground" aria-hidden>
        ₹
      </span>
      <Input {...props} inputMode="decimal" className="pl-8 tabular-nums" autoComplete="off" />
    </div>
  );
}

export function PartForm({ open, onOpenChange, options, partId, defaults, branchName, trackQuantity = true }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Part No. follows the name, brand and first model on a new part until someone types or scans their own.
  // Clearing the field hands it back to the suggestion.
  const manualPartNumber = useRef(Boolean(defaults?.partNumber));
  const suggestionRequest = useRef(0);
  const form = useForm<PartInput>({
    resolver: zodResolver(partSchema, undefined, { raw: true }) as never,
    defaultValues: { ...EMPTY, ...defaults },
  });
  const { register, handleSubmit, setError, setValue, getValues, control, formState } = form;
  // Selling price follows the purchase price (+25%) until someone types their own.
  const [suggestedSell, setSuggestedSell] = useState<string | null>(null);
  const purchaseField = register("purchasePrice", {
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const next = suggestedSellingPrice(e.target.value);
      const current = (getValues("sellingPrice") ?? "").trim();
      if (next === null || (current !== "" && current !== suggestedSell)) return;
      setSuggestedSell(next);
      setValue("sellingPrice", next, { shouldDirty: true, shouldValidate: formState.isSubmitted });
    },
  });
  const partNumberField = register("partNumber");
  const errors = formState.errors;
  const unsaved = useUnsavedChanges(open && formState.isDirty && !pending);
  const close = unsaved.guardOpenChange(onOpenChange);
  const brandId = useWatch({ control, name: "brandId" });
  const isUniversal = useWatch({ control, name: "isUniversal" });
  const modelIds = useWatch({ control, name: "modelIds" });
  const name = useWatch({ control, name: "name" });
  const brandCustom = useWatch({ control, name: "brandCustom" });
  const partNumber = useWatch({ control, name: "partNumber" });
  const keepsBatches = useWatch({ control, name: "trackBatches" });

  const categoryOptions = useMemo(() => options.categories.map((c) => ({ value: c.id, label: c.name })), [options.categories]);
  const brandOptions = useMemo(
    () => [...options.brands.map((b) => ({ value: b.id, label: b.name })), { value: CUSTOM_BRAND, label: "Other brand (type it in)" }],
    [options.brands],
  );
  const modelLabel = useMemo(() => new Map(options.models.map((m) => [m.id, m.label])), [options.models]);
  const modelOptions = useMemo(
    () => options.models.filter((m) => !modelIds.includes(m.id)).map((m) => ({ value: m.id, label: m.label })),
    [options.models, modelIds],
  );

  const knownLabels = useMemo(() => new Set(modelLabel.values()), [modelLabel]);
  // The server saves the name with the models it fits; show that name before saving.
  const savedName = partNameWithModels(name ?? "", isUniversal ? [] : modelIds.map((id) => modelLabel.get(id) ?? ""), knownLabels);
  const brandName = brandId === CUSTOM_BRAND ? (brandCustom ?? "") : (options.brands.find((b) => b.id === brandId)?.name ?? "");
  const firstModel = isUniversal ? undefined : options.models.find((m) => m.id === modelIds[0]);
  const makeName = firstModel?.makeName ?? "";
  const modelName = firstModel?.modelName ?? "";
  const partNumberEmpty = !partNumber?.trim();

  useEffect(() => {
    if (partId || manualPartNumber.current) return;
    const request = ++suggestionRequest.current;
    const timer = setTimeout(() => {
      void suggestPartNumberFor({ name, brand: brandName, make: makeName, model: modelName }).then((r) => {
        // A later edit, or a number typed in meanwhile, wins over this answer.
        if (!r.ok || request !== suggestionRequest.current || manualPartNumber.current) return;
        if (getValues("partNumber") !== r.data.partNumber) setValue("partNumber", r.data.partNumber, { shouldDirty: true, shouldValidate: formState.isSubmitted });
      });
    }, 300);
    return () => clearTimeout(timer);
    // partNumberEmpty re-runs the suggestion when a typed number is cleared.
  }, [partId, name, brandName, makeName, modelName, partNumberEmpty, getValues, setValue, formState.isSubmitted]);

  function onCategory(categoryId: string) {
    setValue("categoryId", categoryId, { shouldDirty: true });
    const cat = options.categories.find((c) => c.id === categoryId);
    if (!cat) return;
    if (cat.hsnCode) setValue("hsnCode", cat.hsnCode, { shouldDirty: true });
    if (cat.taxRate != null && (TAX_RATES as readonly number[]).includes(cat.taxRate)) setValue("taxRate", String(cat.taxRate), { shouldDirty: true });
  }

  function submit(values: PartInput) {
    startTransition(async () => {
      const result = partId ? await updatePart(partId, values) : await createPart(values);
      if (!result.ok) {
        for (const [field, messages] of Object.entries(result.fieldErrors ?? {})) {
          setError(field as keyof PartInput, { message: messages[0] });
        }
        toast.error(result.message);
        return;
      }
      toast.success(result.message);
      onOpenChange(false);
      if (!partId) router.push(`/inventory/parts/${result.data.id}`);
      else router.refresh();
    });
  }

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent className="w-full overflow-y-auto [--sheet-width:720px]">
        <SheetHeader>
          <SheetTitle>{partId ? "Edit Part" : "Add Part"}</SheetTitle>
          <SheetDescription>Rack, shelf{partId || !trackQuantity ? "" : " and opening stock"} apply to {branchName}.</SheetDescription>
        </SheetHeader>
        <form id="part-form" method="post" onSubmit={handleSubmit(submit)} className="flex flex-col gap-5 px-6 pb-6" noValidate>
          <FormField label="Part Name" required error={errors.name?.message} help={name?.trim() && savedName !== name.trim() ? `Saved as ${savedName}` : undefined}>
            {(p) => <Input {...p} {...register("name")} autoComplete="off" placeholder="Brake pads — front" />}
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField
              label="Part No."
              required={Boolean(partId)}
              error={errors.partNumber?.message}
              help={partId ? undefined : "Filled in from the part name, brand and first model, like BPF-BOS-MS-SWI-001. Type or scan the OEM number to keep your own."}
            >
              {(p) => (
                <InputGroup>
                  <InputGroupInput
                    {...p}
                    {...partNumberField}
                    onChange={(e) => {
                      manualPartNumber.current = e.target.value.trim() !== "";
                      void partNumberField.onChange(e);
                    }} className="font-mono uppercase placeholder:font-sans placeholder:normal-case" autoComplete="off" placeholder={partId ? "BP-SW-1102" : "Fills in from the part name"} />
                  <InputGroupAddon align="inline-end">
                    <ScanPartNumberButton
                      onScan={(no) => {
                        manualPartNumber.current = true;
                        setValue("partNumber", no, { shouldDirty: true, shouldValidate: true });
                      }}
                    />
                  </InputGroupAddon>
                </InputGroup>
              )}
            </FormField>
            <FormField label="Type" error={errors.type?.message}>
              {(p) => <FormSelect {...p} control={control} name="type" options={TYPE_OPTIONS} />}
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Category" error={errors.categoryId?.message}>
              {(p) => (
                <Controller
                  control={control}
                  name="categoryId"
                  render={({ field }) => (
                    <ComboboxInput
                      {...p}
                      value={field.value ?? ""}
                      onChange={onCategory}
                      onBlur={field.onBlur}
                      options={categoryOptions}
                      placeholder="Search categories"
                    />
                  )}
                />
              )}
            </FormField>
            <FormField label="Brand" error={errors.brandId?.message}>
              {(p) => <FormCombobox {...p} control={control} name="brandId" options={brandOptions} placeholder="Search brands" />}
            </FormField>
          </div>
          {brandId === CUSTOM_BRAND && (
            <FormField label="Brand Name" required error={errors.brandCustom?.message}>
              {(p) => <Input {...p} {...register("brandCustom")} autoComplete="off" />}
            </FormField>
          )}

          <div className="flex flex-col gap-3">
            <label className="flex items-center justify-between gap-4 rounded-md border border-border px-3.5 py-3">
              <span>
                <span className="block text-sm font-medium text-foreground">Universal</span>
                <span className="block text-sm text-muted-foreground">Fits any car, e.g. engine oil or wiper fluid.</span>
              </span>
              <Controller
                control={control}
                name="isUniversal"
                render={({ field }) => <Switch checked={field.value} onCheckedChange={(v) => field.onChange(Boolean(v))} aria-label="Universal part" />}
              />
            </label>
            {!isUniversal && (
              <FormField label="Compatible Models" required error={errors.modelIds?.message ?? errors.modelIds?.root?.message}>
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
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Unit" error={errors.unit?.message}>
              {(p) => <FormSelect {...p} control={control} name="unit" options={unitOptions(defaults?.unit)} />}
            </FormField>
            <FormField label="HSN" error={errors.hsnCode?.message}>
              {(p) => <Input {...p} {...register("hsnCode")} inputMode="numeric" maxLength={8} className="font-mono" />}
            </FormField>
            <FormField label="GST Rate" error={errors.taxRate?.message}>
              {(p) => <FormSelect {...p} control={control} name="taxRate" options={TAX_OPTIONS} />}
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Purchase Price" error={errors.purchasePrice?.message}>
              {(p) => <Rupees {...p} {...purchaseField} />}
            </FormField>
            <FormField label="Selling Price" required error={errors.sellingPrice?.message} help={`Purchase price + ${DEFAULT_MARKUP_PERCENT}%, rounded to the rupee. Change it if needed.`}>
              {(p) => <Rupees {...p} {...register("sellingPrice")} />}
            </FormField>
            <FormField label="MRP" error={errors.mrp?.message}>
              {(p) => <Rupees {...p} {...register("mrp")} />}
            </FormField>
          </div>
          {trackQuantity && (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Reorder Level" error={errors.reorderLevel?.message} help="Shown as low stock at or below this.">
              {(p) => <Input {...p} {...register("reorderLevel")} inputMode="decimal" className="tabular-nums" />}
            </FormField>
            <FormField label="Max Level" error={errors.maxLevel?.message}>
              {(p) => <Input {...p} {...register("maxLevel")} inputMode="decimal" className="tabular-nums" />}
            </FormField>
          </div>
          )}
          <div className={partId || !trackQuantity ? "grid gap-4 sm:grid-cols-2" : "grid gap-4 sm:grid-cols-3"}>
            <FormField label="Rack" error={errors.rack?.message}>
              {(p) => <Input {...p} {...register("rack")} autoComplete="off" placeholder="R2" />}
            </FormField>
            <FormField label="Shelf" error={errors.shelf?.message}>
              {(p) => <Input {...p} {...register("shelf")} autoComplete="off" placeholder="S4" />}
            </FormField>
            {!partId && trackQuantity && (
              <FormField label="Opening Stock" error={errors.openingStock?.message}>
                {(p) => <Input {...p} {...register("openingStock")} inputMode="decimal" className="tabular-nums" placeholder="0" />}
              </FormField>
            )}
          </div>
          {trackQuantity && BATCHES_ENABLED && (
            <div className="flex items-start justify-between gap-4 rounded-lg border border-border p-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Keep Batches</p>
                <p className="text-sm text-muted-foreground">Asks for a batch number and expiry when it arrives, and uses the earliest expiry first. For paint, coatings and chemicals.</p>
                {defaults?.trackBatches && !keepsBatches && <p className="mt-1 text-sm text-warning-text">Saving clears which batches the stock is in. The stock itself stays.</p>}
              </div>
              <Controller control={control} name="trackBatches" render={({ field }) => <Switch checked={field.value ?? false} onCheckedChange={(v) => field.onChange(Boolean(v))} aria-label="Keep batches" />} />
            </div>
          )}
          <FormField label="Description" error={errors.description?.message}>
            {(p) => <Textarea {...p} {...register("description")} rows={3} />}
          </FormField>
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t border-border">
          <Button type="button" variant="ghost" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" form="part-form" disabled={pending}>
            {pending ? "Saving…" : partId ? "Save Changes" : "Add Part"}
          </Button>
        </SheetFooter>
        {unsaved.dialog}
      </SheetContent>
    </Sheet>
  );
}
