"use client";

import { useMemo, useState } from "react";
import { Hammer, Package, Wrench } from "lucide-react";
import { toast } from "sonner";
import { FormField } from "@/components/forms/form-field";
import { ComboboxInput, SelectInput } from "@/components/forms/fields";
import { ChargeDescription } from "@/features/estimates/charge-description";
import { LoadOnOpen } from "@/components/forms/load-on-open";
import { CatalogPicker, type CatalogGroup } from "@/components/forms/catalog-picker";
import { Button } from "@bms-carvolf/ui/button";
import { Checkbox } from "@bms-carvolf/ui/checkbox";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@bms-carvolf/ui/sheet";
import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { formatDuration, formatPricePaise } from "@bms-carvolf/utils/format";
import { shortfallMilli, stockLabel, type StockOption } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import type { CarFit, PartFitment } from "@bms-carvolf/core/features/job-sheets/fitment";
import { partSub, usePartFit } from "@/features/inventory/parts/part-fit";
import { formatQty, fromMilli, toMilli } from "@bms-carvolf/core/lib/quantity";
import { addLine, loadLineOptions } from "@bms-carvolf/core/features/job-sheets/actions";
import { addLineSchema, GST_RATES, paiseToInput } from "@bms-carvolf/core/features/job-sheets/schemas";
import { useSheetAction } from "./sheet-actions";

export type ServicePartOption = { partId: string; name: string; unit: string; quantity: string; unitPrice: number; source: "garage" | "suggested"; typeName: string | null } & StockOption;
export type CatalogueService = {
  id: string;
  name: string;
  category: string | null;
  price: number;
  priceIncludesTax: boolean;
  taxRate: number;
  minutes: number;
  /** Parts the service brings onto the job card (Settings → Service Parts, else suggested). */
  parts: ServicePartOption[];
  missingParts: { typeName: string; quantity: string }[];
};
export type CataloguePart = { id: string; partNumber: string; name: string; category: string | null; brand: string | null; unit: string; sellingPrice: number; taxRate: number; fits: string } & StockOption & PartFitment;

type Mode = "service" | "part" | "labour";
const TITLES: Record<Mode, string> = { service: "Add Service", part: "Add Part", labour: "Add Labour" };
const HINTS: Record<Mode, string> = {
  part: "Inventory parts are reserved now and issued at Work Complete. A typed name is an outside part, billed but not taken from stock.",
  service: "Adds the service to Requested Service, with the parts it uses.",
  labour: "Adds a labour charge. Labour is one price for the whole job.",
};
const GST_OPTIONS = GST_RATES.map((r) => ({ value: String(r), label: `${r / 100}% GST` }));

/** Catalogue price before tax: a tax-inclusive service price is split back to the taxable amount. */
function exTax(s: CatalogueService) {
  return s.priceIncludesTax ? Math.round((s.price * 10_000) / (10_000 + s.taxRate)) : s.price;
}

const safeMilli = (v: string) => {
  try {
    return toMilli(v);
  } catch {
    return null;
  }
};

/** Job card section header buttons (Add Service, Add Part, Add Labour, Create PO): one fixed size. */
export const SECTION_BUTTON = "w-32 shrink-0 justify-center";

type LineFormProps = { woId: string; services: CatalogueService[]; parts: CataloguePart[]; car: CarFit | null; onDone: () => void };

/** Labour needs no catalogue; services and parts are read when the sheet opens. */
const NO_CATALOGUE = { services: [], parts: [], car: null };

/** Add Service / Add Part / Add Labour, in the header of each job card section. */
export function AddLineButton({ kind, woId }: { kind: Mode; woId: string }) {
  const [open, setOpen] = useState(false);
  const Icon = kind === "service" ? Wrench : kind === "part" ? Package : Hammer;
  return (
    <>
      <Button size="sm" variant="outline" className={SECTION_BUTTON} onClick={() => setOpen(true)}>
        <Icon />
        {TITLES[kind]}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="gap-0 p-6">
          <SheetHeader className="p-0 pb-6">
            <SheetTitle>{TITLES[kind]}</SheetTitle>
            <SheetDescription>{HINTS[kind]}</SheetDescription>
          </SheetHeader>
          {kind === "labour" ? (
            <AddLineForm mode={kind} woId={woId} {...NO_CATALOGUE} onDone={() => setOpen(false)} />
          ) : (
            <LoadOnOpen load={() => loadLineOptions(woId, kind)} label={kind === "part" ? "Loading parts" : "Loading services"}>
              {(options) => <AddLineForm mode={kind} woId={woId} {...options} onDone={() => setOpen(false)} />}
            </LoadOnOpen>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

function AddLineForm({ mode, woId, services, parts, car, onDone }: LineFormProps & { mode: Mode }) {
  const { pending, run } = useSheetAction();
  const [itemId, setItemId] = useState("");
  const [description, setDescription] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unitPrice, setUnitPrice] = useState("");
  const [discount, setDiscount] = useState("");
  const [taxRate, setTaxRate] = useState("1800");
  const [underWarranty, setUnderWarranty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  // The picked service's parts, all ticked by default.
  const [withParts, setWithParts] = useState<(ServicePartOption & { checked: boolean; qty: string })[]>([]);
  const selectedService = mode === "service" ? services.find((s) => s.id === itemId) : undefined;

  const serviceOptions = useMemo(
    () => services.map((s) => ({ value: s.id, label: s.name, group: s.category || "Other Services", sub: [formatPricePaise(s.price), s.minutes ? formatDuration(s.minutes) : null].filter(Boolean).join(" · ") })),
    [services],
  );
  // Search the parts that fit the job's car (Show All Parts for the rest), or type a name to add an outside part.
  const fit = usePartFit(parts, car);
  const partGroups = useMemo(() => {
    const map = new Map<string, CatalogGroup>();
    for (const p of fit.shown) {
      const k = p.category || "Other Parts";
      if (!map.has(k)) map.set(k, { label: k, items: [] });
      map.get(k)!.items.push({ value: p.id, label: p.name, sub: partSub(p) });
    }
    return [...map.values()];
  }, [fit.shown]);
  const selectedPart = mode === "part" ? parts.find((p) => p.id === itemId) : undefined;
  const wanted = safeMilli(quantity);
  const shortBy = selectedPart ? shortfallMilli(selectedPart, wanted) : 0;

  function pick(id: string) {
    setItemId(id);
    if (mode === "service") {
      const s = services.find((x) => x.id === id);
      if (s) setUnitPrice(paiseToInput(exTax(s)));
      setWithParts((s?.parts ?? []).map((p) => ({ ...p, checked: true, qty: fromMilli(toMilli(p.quantity)) })));
    } else if (mode === "part") {
      const p = parts.find((x) => x.id === id);
      if (p) setUnitPrice(paiseToInput(p.sellingPrice));
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    // A part under warranty is free; the price typed before ticking comes back if it's unticked.
    const partPrice = underWarranty ? { unitPrice: "0", discount: "", underWarranty } : { unitPrice, discount };
    const input =
      mode === "service"
        ? { kind: "service" as const, garageServiceId: itemId, quantity, unitPrice, discount, parts: withParts.filter((p) => p.checked).map((p) => ({ partId: p.partId, quantity: p.qty })) }
        : mode === "part"
          ? itemId
            ? { kind: "part" as const, partId: itemId, quantity, ...partPrice }
            : { kind: "part" as const, partId: "", description, quantity, ...partPrice, taxRate }
          : { kind: "labour" as const, description, unitPrice, discount, taxRate };
    const parsed = addLineSchema.safeParse(input);
    if (!parsed.success) {
      const fe = fieldErrorsFrom(parsed.error);
      setErrors(fe);
      // Say why, even when the problem is on something the sheet doesn't show as a field.
      const shown = new Set(
        mode === "service" ? ["garageServiceId", "quantity", "unitPrice", "discount"] : mode === "part" ? ["partId", "quantity", "unitPrice", "discount", ...(itemId ? [] : ["taxRate"])] : ["description", "unitPrice", "discount", "taxRate"],
      );
      const hidden = Object.entries(fe).find(([k]) => !shown.has(k));
      toast.error(hidden?.[1][0] ?? "Check the highlighted fields.");
      return;
    }
    setErrors({});
    run(async () => {
      const r = await addLine(woId, input);
      if (!r.ok && r.fieldErrors) setErrors(r.fieldErrors);
      return r;
    }, onDone);
  }

  const err = (k: string) => errors[k]?.[0];
  return (
    <>
      <form id="add-line-form" method="post" noValidate onSubmit={submit} className="flex flex-1 flex-col gap-5 overflow-y-auto">
        {/* Two columns: the item (service, part or description) beside its first number, then the rest in pairs. */}
        <div className="grid grid-cols-2 gap-4">
          {mode === "service" && (
            <FormField label="Service" required error={err("garageServiceId")}>
              {(p) => <ComboboxInput {...p} value={itemId} onChange={pick} options={serviceOptions} autoOpen placeholder="Search services" emptyText={services.length ? "No service with that name." : "No services yet. A Garage Admin adds them in Settings → Services."} />}
            </FormField>
          )}
          {mode === "part" && (
            <FormField label="Part" required error={err("partId")} help={!itemId && description ? "Outside part: billed, not taken from stock" : undefined}>
              {(p) => (
                <CatalogPicker
                  {...p}
                  value={itemId}
                  display={selectedPart?.name ?? description}
                  groups={partGroups}
                  autoOpen
                  searchFirst
                  onChange={(id) => {
                    setDescription("");
                    pick(id);
                  }}
                  onCreate={(text) => {
                    setItemId("");
                    setDescription(text.charAt(0).toUpperCase() + text.slice(1));
                  }}
                  footer={fit.footer}
                  placeholder="Select or type a part"
                  searchPlaceholder="Search part no., name, brand or car"
                />
              )}
            </FormField>
          )}
          {mode === "labour" && (
            <FormField label="Description" required error={err("description")} help="Pick one, or type your own">
              {(p) => <ChargeDescription {...p} value={description} onChange={setDescription} placeholder="Select or type" />}
            </FormField>
          )}
          {mode !== "labour" && (
            <FormField label="Quantity" required error={err("quantity")} help={selectedPart ? `Unit: ${selectedPart.unit}` : undefined}>
              {(p) => <Input {...p} value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="decimal" className="tabular-nums" />}
            </FormField>
          )}
          <FormField label={mode === "labour" ? "Amount (₹)" : "Unit Price (₹)"} required error={err("unitPrice")} help={mode === "labour" ? "For the whole job, before GST" : underWarranty ? "Free under warranty" : "Before GST"}>
            {(p) => <Input {...p} value={underWarranty ? "0" : unitPrice} disabled={underWarranty} onChange={(e) => setUnitPrice(e.target.value)} inputMode="decimal" className="tabular-nums" />}
          </FormField>
          <FormField label="Discount (₹)" error={err("discount")} help="On the whole line">
            {(p) => <Input {...p} value={underWarranty ? "" : discount} disabled={underWarranty} onChange={(e) => setDiscount(e.target.value)} inputMode="decimal" className="tabular-nums" placeholder="0" />}
          </FormField>
          {(mode === "labour" || (mode === "part" && !itemId && description)) && (
            <FormField label="GST" required error={err("taxRate")}>
              {(p) => <SelectInput {...p} value={taxRate} onChange={setTaxRate} options={GST_OPTIONS} />}
            </FormField>
          )}
        </div>
        {mode === "part" && (
          <div className="flex items-start gap-3">
            <Checkbox id="under-warranty" className="mt-0.5" checked={underWarranty} onCheckedChange={(v) => setUnderWarranty(v === true)} aria-describedby="under-warranty-help" />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="under-warranty">Covered in Warranty</Label>
              <p id="under-warranty-help" className="text-xs text-muted-foreground">The customer isn&apos;t charged for this part.</p>
            </div>
          </div>
        )}
        {selectedService && (withParts.length > 0 || selectedService.missingParts.length > 0) && (
          <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-4">
            <legend className="px-1 text-sm font-medium">Parts for This Service</legend>
            {withParts.map((p, i) => {
              const short = shortfallMilli(p, safeMilli(p.qty) ?? 0) > 0;
              return (
                <div key={p.partId} className="grid grid-cols-[auto_minmax(0,1fr)_5.5rem] items-center gap-3">
                  <Checkbox
                    id={`svc-part-${p.partId}`}
                    checked={p.checked}
                    onCheckedChange={(v) => setWithParts((ps) => ps.map((x, j) => (j === i ? { ...x, checked: v === true } : x)))}
                  />
                  <label htmlFor={`svc-part-${p.partId}`} className="min-w-0 text-sm">
                    <span className="block truncate">{p.name}</span>
                    <span className={short ? "block text-xs text-warning-text" : "block text-xs text-muted-foreground"}>
                      {formatPricePaise(p.unitPrice)} · {stockLabel(p, (q) => formatQty(q, p.unit))}{p.source === "suggested" && p.typeName ? ` · picked for ${p.typeName}` : ""}
                    </span>
                  </label>
                  <Input
                    aria-label={`Quantity of ${p.name}`}
                    value={p.qty}
                    disabled={!p.checked}
                    onChange={(e) => setWithParts((ps) => ps.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                    inputMode="decimal"
                    className="tabular-nums"
                  />
                </div>
              );
            })}
            {selectedService.missingParts.length > 0 && (
              <p className="text-xs text-muted-foreground">
                No {selectedService.missingParts.map((m) => m.typeName).join(" or ")} in your inventory. Add it with Add Part.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {selectedService.parts[0]?.trackQuantity === false
                ? "Ticked parts are added at their selling price."
                : "Ticked parts are added at their selling price and reserved from stock; short ones go pending."}
            </p>
          </fieldset>
        )}
        {selectedPart && shortBy > 0 && (
          <p className="rounded-md bg-background px-3 py-2 text-sm text-muted-foreground">
            Only {formatQty(selectedPart.available, selectedPart.unit)} available at this branch. The rest will be pending; raise a PO from the parts list.
          </p>
        )}
      </form>
      <SheetFooter className="flex-row justify-end gap-2 p-0 pt-6">
        <Button variant="ghost" type="button" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" form="add-line-form" disabled={pending}>
          {pending ? "Adding…" : TITLES[mode]}
        </Button>
      </SheetFooter>
    </>
  );
}
