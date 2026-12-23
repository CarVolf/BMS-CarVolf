"use client";

import { useMemo, useState } from "react";
import { Controller, useFieldArray, useWatch, type FieldErrors, type UseFormReturn } from "react-hook-form";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@bms-carvolf/ui/button";
import { Card, CardHeader, CardTitle } from "@bms-carvolf/ui/card";
import { Input } from "@bms-carvolf/ui/input";
import { Label } from "@bms-carvolf/ui/label";
import { Switch } from "@bms-carvolf/ui/switch";
import { SelectInput } from "@/components/forms/fields";
import { ChargeDescription } from "./charge-description";
import { CatalogPicker, type CatalogGroup } from "@/components/forms/catalog-picker";
import { BODY_ACTIONS, BODY_PANELS } from "@bms-carvolf/core/config/body-panels";
import { formatRateBp, TAX_RATE_OPTIONS } from "@bms-carvolf/core/features/settings/settings-schemas";
import { formatDuration, formatINR, formatPricePaise } from "@bms-carvolf/utils/format";
import { partSub, usePartFit } from "@/features/inventory/parts/part-fit";
import { formatQty, fromMilli, toMilli, unitName } from "@bms-carvolf/core/lib/quantity";
import {
  CHARGE_KIND_LABELS,
  CHARGE_KINDS,
  lineGross,
  paiseToInput,
  parseDiscount,
  priceEstimate,
  resolveDiscount,
  type EstimateInput,
  type EstimateLineDraft,
} from "@bms-carvolf/core/features/estimates/schemas";
import type { EstimateFormOptions } from "@bms-carvolf/core/features/estimates/queries";

/*
 * Services, Parts and Service & Other Charges cards plus the GST/discount summary, shared by the
 * estimate builder and Create Job Card. Both forms hold these fields at the top level
 * (`linesShape` in ./schemas), so the editor works on the parent's react-hook-form.
 */

export type LinesValues = Pick<EstimateInput, "services" | "parts" | "charges" | "discountMode" | "discountValue" | "withGst">;
/** The parent form, seen through the line fields it shares (paths are identical at runtime). */
export type LinesForm = UseFormReturn<LinesValues>;

// Line rows go single-line only at 2xl: beside the summary column, xl leaves ~590px, too narrow for the pickers.
const SERVICE_COLS = "2xl:grid-cols-[minmax(0,1fr)_88px_120px_96px_112px_32px]";
const PART_COLS = "2xl:grid-cols-[minmax(0,1fr)_96px_120px_96px_112px_32px]";
const CHARGE_COLS = "2xl:grid-cols-[128px_minmax(0,1fr)_120px_96px_112px_32px]";

/** Forgiving parse for the live summary only; the server validates properly. */
function money(v: string | undefined): number {
  const raw = (v ?? "").replace(/[₹,\s]/g, "");
  return /^\d+(\.\d{1,2})?$/.test(raw) ? Math.round(Number(raw) * 100) : 0;
}
function qty(v: string | undefined): string {
  const t = v?.trim() ?? "";
  return /^\d+(\.\d{1,3})?$/.test(t) ? t : "0";
}

function previewLines(v: Partial<LinesValues>): EstimateLineDraft[] {
  const base = { garageServiceId: null, partId: null, minutes: null };
  return [
    ...(v.services ?? []).map((s) => ({ ...base, kind: "service" as const, description: s?.description ?? "", quantity: "1", unitPrice: money(s?.unitPrice), taxRate: Number(s?.taxRate) || 0 })),
    ...(v.parts ?? []).map((p) => ({ ...base, kind: "part" as const, description: p?.description ?? "", quantity: qty(p?.quantity), unitPrice: money(p?.unitPrice), taxRate: Number(p?.taxRate) || 0 })),
    ...(v.charges ?? []).map((c) => ({ ...base, kind: c?.kind ?? "other", description: c?.description ?? "", quantity: "1", unitPrice: money(c?.unitPrice), taxRate: Number(c?.taxRate) || 0 })),
  ];
}

function rateOptions(current: string | undefined) {
  const rates: number[] = [...TAX_RATE_OPTIONS];
  const n = Number(current);
  if (current && /^\d+$/.test(current) && !rates.includes(n)) rates.push(n);
  return rates.sort((a, b) => a - b).map((bp) => ({ value: String(bp), label: formatRateBp(bp) }));
}

function groupBy<T>(items: T[], key: (t: T) => string, item: (t: T) => CatalogGroup["items"][number]): CatalogGroup[] {
  const map = new Map<string, CatalogGroup>();
  for (const t of items) {
    const k = key(t);
    if (!map.has(k)) map.set(k, { label: k, items: [] });
    map.get(k)!.items.push(item(t));
  }
  return [...map.values()];
}

/** Items already on another line can't be picked twice. */
function disableChosen(groups: CatalogGroup[], chosen: Set<string | undefined>, current: string): CatalogGroup[] {
  return groups.map((g) => ({ ...g, items: g.items.map((i) => ({ ...i, disabled: i.value !== current && chosen.has(i.value) })) }));
}

export function Err({ message }: { message?: string }) {
  return message ? <p className="text-sm text-destructive">{message}</p> : null;
}

function CellLabel({ children }: { children: React.ReactNode }) {
  return (
    <span aria-hidden className="text-sm font-medium text-muted-foreground 2xl:hidden">
      {children}
    </span>
  );
}

function ColumnHeads({ cols, labels }: { cols: string; labels: string[] }) {
  return (
    <div aria-hidden className={`hidden gap-3 px-4 pb-2 text-sm font-medium text-muted-foreground 2xl:grid ${cols}`}>
      {labels.map((l, i) => (
        <span key={i} className={l === "Amount" ? "text-right" : undefined}>
          {l}
        </span>
      ))}
    </div>
  );
}

function arrayMessage(e: FieldErrors<LinesValues>[keyof LinesValues] | undefined): string | undefined {
  const x = e as { message?: unknown; root?: { message?: unknown } } | undefined;
  if (typeof x?.message === "string") return x.message;
  if (typeof x?.root?.message === "string") return x.root.message;
  return undefined;
}

const PANEL_OPTIONS = [{ value: "", label: "No panel" }, ...Object.entries(BODY_PANELS).map(([value, label]) => ({ value, label }))];
const ACTION_OPTIONS = [{ value: "", label: "Not set" }, ...Object.entries(BODY_ACTIONS).map(([value, label]) => ({ value, label }))];

/** The panel a Body Shop line is for, and what is done to it. */
function BodyFields({ control, list, i }: { control: LinesForm["control"]; list: "services" | "parts" | "charges"; i: number }) {
  return (
    <div className="col-span-full grid max-w-xl grid-cols-2 gap-3">
      <div className="flex flex-col gap-1">
        <span aria-hidden className="text-sm font-medium text-muted-foreground">Panel</span>
        <Controller control={control} name={`${list}.${i}.panel`} render={({ field }) => <SelectInput aria-label={`Panel, ${list} line ${i + 1}`} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} options={PANEL_OPTIONS} />} />
      </div>
      <div className="flex flex-col gap-1">
        <span aria-hidden className="text-sm font-medium text-muted-foreground">Work</span>
        <Controller control={control} name={`${list}.${i}.bodyAction`} render={({ field }) => <SelectInput aria-label={`Work, ${list} line ${i + 1}`} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} options={ACTION_OPTIONS} />} />
      </div>
    </div>
  );
}

/** Live totals for the summary: the same maths the server uses when it saves. */
export function useLinesSummary(form: LinesForm, interState: boolean) {
  const values = useWatch({ control: form.control }) as Partial<LinesValues>;
  const withGst = values.withGst ?? true;
  const lines = previewLines(values);
  const subtotal = lines.reduce((s, l) => s + lineGross(l), 0);
  const discountOk = parseDiscount(values.discountMode ?? "amount", values.discountValue) !== null;
  const discount = resolveDiscount(subtotal, values.discountMode ?? "amount", values.discountValue);
  return { withGst, discountOk, summary: priceEstimate(lines, { discount, withGst, interState }) };
}

/**
 * The three line cards. `keep` lists catalogue services and parts already on the document, so
 * an inactive one stays selectable while it is still on it.
 */
export function LineCards({
  form,
  options,
  keep = { services: [], parts: [] },
  partsHint,
  autoAddParts = false,
  showServices = true,
  body = false,
}: {
  form: LinesForm;
  options: EstimateFormOptions;
  keep?: { services: string[]; parts: string[] };
  partsHint: string;
  /** Job cards: picking a service also adds the parts it uses (Settings → Service Parts). */
  autoAddParts?: boolean;
  /** Job cards in garages without Job Card Services (Garage Features): no Services section. */
  showServices?: boolean;
  /** Body Shop jobs: each line says which panel and what is done, and the same work can be on several panels. */
  body?: boolean;
}) {
  const { register, control, setValue, formState } = form;
  const errors = formState.errors;
  const services = useFieldArray({ control, name: "services" });
  const parts = useFieldArray({ control, name: "parts" });
  const charges = useFieldArray({ control, name: "charges" });
  const values = useWatch({ control }) as Partial<LinesValues>;
  const withGst = values.withGst ?? true;
  const [partsNote, setPartsNote] = useState<string | null>(null);
  // The line just added with Add Service / Add Part opens its picker, cursor in the search box.
  // The picker reads this only when it mounts; parts a service adds reset it, so they stay closed.
  const [justAdded, setJustAdded] = useState<"services" | "parts" | null>(null);

  /** Add the parts a service uses that aren't on the document yet, and say what was added. */
  function addServiceParts(service: EstimateFormOptions["services"][number]) {
    const onDoc = new Set((form.getValues("parts") ?? []).map((p) => p?.partId).filter(Boolean));
    const added: string[] = [];
    setJustAdded(null);
    for (const p of service.parts) {
      if (onDoc.has(p.partId)) continue;
      parts.append({ partId: p.partId, description: p.name, quantity: fromMilli(toMilli(p.quantity)), unitPrice: paiseToInput(p.unitPrice), taxRate: String(p.taxRate) });
      added.push(`${p.name} × ${fromMilli(toMilli(p.quantity))}`);
    }
    const missing = service.missingParts.map((m) => m.typeName);
    if (!added.length && !missing.length) return setPartsNote(null);
    setPartsNote(
      [added.length ? `Added for ${service.name}: ${added.join(", ")}.` : null, missing.length ? `No ${missing.join(" or ")} in your inventory; add it yourself.` : null].filter(Boolean).join(" "),
    );
  }

  const svcById = useMemo(() => new Map(options.services.map((s) => [s.id, s])), [options.services]);
  const partById = useMemo(() => new Map(options.parts.map((p) => [p.id, p])), [options.parts]);
  const chosenSvc = new Set((values.services ?? []).map((s) => s?.garageServiceId).filter(Boolean));
  const chosenParts = new Set((values.parts ?? []).map((p) => p?.partId).filter(Boolean));
  const keepServices = keep.services.join(",");
  const keepParts = keep.parts.join(",");
  // Grouped by category, each with its price and time / stock under the name.
  const serviceGroups = useMemo(
    () =>
      groupBy(
        options.services.filter((s) => s.isActive || keepServices.split(",").includes(s.id)),
        (s) => s.category || "Other Services",
        (s) => ({ value: s.id, label: s.name, sub: [formatPricePaise(s.unitPrice), s.minutes ? formatDuration(s.minutes) : null].filter(Boolean).join(" · ") }),
      ),
    [options.services, keepServices],
  );
  // Parts that fit the job's car (and universal ones), with Show All Parts under the list.
  const onDoc = [...new Set([...keep.parts, ...chosenParts].filter((id): id is string => Boolean(id)))];
  const listable = useMemo(() => options.parts.filter((p) => p.isActive || keepParts.split(",").includes(p.id)), [options.parts, keepParts]);
  const fit = usePartFit(listable, options.car, onDoc);
  const partGroups = useMemo(
    () =>
      groupBy(
        fit.shown,
        (p) => p.category || "Other Parts",
        (p) => ({ value: p.id, label: p.name, sub: partSub(p) }),
      ),
    [fit.shown],
  );

  return (
    <>
      {/* ---------- Services ---------- */}
      {showServices && (
      <Card className="gap-0">
        <CardHeader className="pb-3">
          <CardTitle>Services</CardTitle>
        </CardHeader>
        {services.fields.length > 0 && <ColumnHeads cols={SERVICE_COLS} labels={["Service", "Time (min)", "Price (₹)", "GST", "Amount", ""]} />}
        <ul className="flex flex-col">
          {services.fields.map((f, i) => {
            const e = errors.services?.[i];
            const l = values.services?.[i];
            const custom = l?.custom ?? f.custom;
            return (
              <li key={f.id} className={`grid grid-cols-2 gap-3 border-t border-border px-4 py-3 2xl:items-start ${SERVICE_COLS}`}>
                <div className="col-span-2 flex flex-col gap-1 2xl:col-span-1">
                  <CellLabel>Service</CellLabel>
                  <Controller
                    control={control}
                    name={`services.${i}.garageServiceId`}
                    render={({ field }) => {
                      // A typed name that isn't in the catalogue is kept as a custom service line.
                      const name = l?.description ?? f.description;
                      return (
                        <CatalogPicker
                          aria-label={`Service, line ${i + 1}`}
                          autoOpen={justAdded === "services" && i === services.fields.length - 1}
                          aria-invalid={e?.garageServiceId || e?.description ? true : undefined}
                          value={custom ? "" : field.value}
                          display={name}
                          onBlur={field.onBlur}
                          onChange={(v) => {
                            field.onChange(v);
                            setValue(`services.${i}.custom`, false);
                            const s = svcById.get(v);
                            setValue(`services.${i}.description`, s?.name ?? "");
                            if (!s) return;
                            setValue(`services.${i}.unitPrice`, paiseToInput(s.unitPrice));
                            setValue(`services.${i}.minutes`, String(s.minutes));
                            setValue(`services.${i}.taxRate`, String(s.taxRate));
                            if (autoAddParts) addServiceParts(s);
                          }}
                          onCreate={(text) => {
                            field.onChange("");
                            setValue(`services.${i}.custom`, true);
                            setValue(`services.${i}.description`, text, { shouldValidate: formState.isSubmitted });
                          }}
                          groups={body ? serviceGroups : disableChosen(serviceGroups, chosenSvc, field.value)}
                          placeholder="Select or type a service"
                          searchPlaceholder="Search services"
                        />
                      );
                    }}
                  />
                  <Err message={e?.garageServiceId?.message ?? e?.description?.message} />
                  {!custom && l?.minutes && /^\d+$/.test(l.minutes) && <p className="text-xs text-muted-foreground 2xl:hidden">About {formatDuration(Number(l.minutes))}</p>}
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>Time (min)</CellLabel>
                  <Input aria-label={`Time in minutes, line ${i + 1}`} aria-invalid={e?.minutes ? true : undefined} {...register(`services.${i}.minutes`)} inputMode="numeric" className="tabular-nums" placeholder="—" />
                  <Err message={e?.minutes?.message} />
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>Price (₹)</CellLabel>
                  <Input aria-label={`Price in rupees, line ${i + 1}`} aria-invalid={e?.unitPrice ? true : undefined} {...register(`services.${i}.unitPrice`)} inputMode="decimal" className="tabular-nums" placeholder="0" />
                  <Err message={e?.unitPrice?.message} />
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>GST</CellLabel>
                  <Controller
                    control={control}
                    name={`services.${i}.taxRate`}
                    render={({ field }) => <SelectInput aria-label={`GST rate, line ${i + 1}`} value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={rateOptions(field.value)} disabled={!withGst} />}
                  />
                  <Err message={e?.taxRate?.message} />
                </div>
                <p className="flex h-10 items-center self-end text-sm tabular-nums 2xl:justify-end 2xl:self-auto">{formatINR(money(l?.unitPrice) / 100)}</p>
                <Button type="button" variant="ghost" size="icon-sm" className="mt-1 justify-self-end" aria-label={`Remove service line ${i + 1}`} onClick={() => services.remove(i)}>
                  <Trash2 />
                </Button>
                {body && <BodyFields control={control} list="services" i={i} />}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 pt-3">
          <Button type="button" variant="outline" size="sm" onClick={() => {
              // shouldFocus would put the cursor in Time (the picker holds no input ref); the picker opens instead.
              services.append({ custom: false, garageServiceId: "", description: "", minutes: "", unitPrice: "", taxRate: "1800" }, { shouldFocus: false });
              setJustAdded("services");
            }}>
            <Plus />
            Add Service
          </Button>
          <Err message={arrayMessage(errors.services)} />
        </div>
      </Card>
      )}

      {/* ---------- Parts ---------- */}
      <Card className="gap-0">
        <CardHeader className="pb-3">
          <CardTitle>Parts</CardTitle>
        </CardHeader>
        {parts.fields.length > 0 && <ColumnHeads cols={PART_COLS} labels={["Part", "Quantity", "Unit Price (₹)", "GST", "Amount", ""]} />}
        <ul className="flex flex-col">
          {parts.fields.map((f, i) => {
            const e = errors.parts?.[i];
            const l = values.parts?.[i];
            const p = l?.partId ? partById.get(l.partId) : undefined;
            const want = toMilli(qty(l?.quantity));
            const have = p ? Math.max(toMilli(p.available), 0) : 0;
            const tracked = p?.trackQuantity !== false;
            return (
              <li key={f.id} className={`grid grid-cols-2 gap-3 border-t border-border px-4 py-3 2xl:items-start ${PART_COLS}`}>
                <div className="col-span-2 flex flex-col gap-1 2xl:col-span-1">
                  <CellLabel>Part</CellLabel>
                  <Controller
                    control={control}
                    name={`parts.${i}.partId`}
                    render={({ field }) => {
                      // A typed name that isn't in the catalogue is an outside part: billed, not taken from stock.
                      const name = l?.description ?? f.description;
                      return (
                        <CatalogPicker
                          aria-label={`Part, line ${i + 1}`}
                          autoOpen={justAdded === "parts" && i === parts.fields.length - 1}
                          searchFirst
                          aria-invalid={e?.partId || e?.description ? true : undefined}
                          value={field.value}
                          display={name}
                          onBlur={field.onBlur}
                          onChange={(v) => {
                            field.onChange(v);
                            const chosen = partById.get(v);
                            setValue(`parts.${i}.description`, chosen?.name ?? "");
                            if (!chosen) return;
                            setValue(`parts.${i}.unitPrice`, paiseToInput(chosen.sellingPrice));
                            setValue(`parts.${i}.taxRate`, String(chosen.taxRate));
                          }}
                          onCreate={(text) => {
                            field.onChange("");
                            setValue(`parts.${i}.description`, text, { shouldValidate: formState.isSubmitted });
                          }}
                          groups={body ? partGroups : disableChosen(partGroups, chosenParts, field.value)}
                          footer={fit.footer}
                          placeholder="Select or type a part"
                          searchPlaceholder="Search part no., name, brand or car"
                        />
                      );
                    }}
                  />
                  <Err message={e?.partId?.message ?? e?.description?.message} />
                  {!l?.partId && l?.description && <p className="text-xs text-muted-foreground">Outside part: billed, not taken from stock</p>}
                  {p && want > 0 && !tracked && (
                    <p className={p.inStock ? "text-xs text-muted-foreground" : "text-xs text-warning-text"}>{p.inStock ? "In stock" : "Marked out of stock"}</p>
                  )}
                  {p &&
                    tracked &&
                    want > 0 &&
                    (have >= want ? (
                      <p className="text-xs text-muted-foreground">{formatQty(p.available, p.unit)} available</p>
                    ) : have === 0 ? (
                      <p className="text-xs text-warning-text">Out of stock, will be ordered</p>
                    ) : (
                      <p className="text-xs text-warning-text">Only {formatQty(p.available, p.unit)} available; the rest will be ordered</p>
                    ))}
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>Quantity</CellLabel>
                  <Input aria-label={`Quantity, line ${i + 1}`} aria-invalid={e?.quantity ? true : undefined} {...register(`parts.${i}.quantity`)} inputMode="decimal" className="tabular-nums" placeholder={unitName(p?.unit) || "Qty"} />
                  <Err message={e?.quantity?.message} />
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>Unit Price (₹)</CellLabel>
                  <Input aria-label={`Unit price in rupees, line ${i + 1}`} aria-invalid={e?.unitPrice ? true : undefined} {...register(`parts.${i}.unitPrice`)} inputMode="decimal" className="tabular-nums" placeholder="0" />
                  <Err message={e?.unitPrice?.message} />
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>GST</CellLabel>
                  <Controller
                    control={control}
                    name={`parts.${i}.taxRate`}
                    render={({ field }) => <SelectInput aria-label={`GST rate, line ${i + 1}`} value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={rateOptions(field.value)} disabled={!withGst} />}
                  />
                  <Err message={e?.taxRate?.message} />
                </div>
                <p className="flex h-10 items-center self-end text-sm tabular-nums 2xl:justify-end 2xl:self-auto">
                  {formatINR(lineGross({ quantity: qty(l?.quantity), unitPrice: money(l?.unitPrice) }) / 100)}
                </p>
                <Button type="button" variant="ghost" size="icon-sm" className="mt-1 justify-self-end" aria-label={`Remove part line ${i + 1}`} onClick={() => parts.remove(i)}>
                  <Trash2 />
                </Button>
                {body && <BodyFields control={control} list="parts" i={i} />}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 pt-3">
          <Button type="button" variant="outline" size="sm" onClick={() => {
              // shouldFocus would put the cursor in Quantity (the picker holds no input ref); the picker opens instead.
              parts.append({ partId: "", description: "", quantity: "1", unitPrice: "", taxRate: "1800" }, { shouldFocus: false });
              setJustAdded("parts");
            }}>
            <Plus />
            Add Part
          </Button>
          {partsNote && (
            <p className="basis-full rounded-md bg-info-subtle px-3 py-2 text-sm text-foreground" role="status">
              {partsNote}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{partsHint}</p>
        </div>
      </Card>

      {/* ---------- Service and other charges ---------- */}
      <Card className="gap-0">
        <CardHeader className="pb-3">
          <CardTitle>Service & Other Charges</CardTitle>
        </CardHeader>
        {charges.fields.length > 0 && <ColumnHeads cols={CHARGE_COLS} labels={["Type", "Description", "Amount (₹)", "GST", "Amount", ""]} />}
        <ul className="flex flex-col">
          {charges.fields.map((f, i) => {
            const e = errors.charges?.[i];
            const l = values.charges?.[i];
            return (
              <li key={f.id} className={`grid grid-cols-2 gap-3 border-t border-border px-4 py-3 2xl:items-start ${CHARGE_COLS}`}>
                <div className="flex flex-col gap-1">
                  <CellLabel>Type</CellLabel>
                  <Controller
                    control={control}
                    name={`charges.${i}.kind`}
                    render={({ field }) => (
                      <SelectInput
                        aria-label={`Charge type, line ${i + 1}`}
                        value={field.value}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        options={CHARGE_KINDS.map((k) => ({ value: k, label: CHARGE_KIND_LABELS[k] }))}
                      />
                    )}
                  />
                </div>
                <div className="col-span-2 row-start-2 flex flex-col gap-1 2xl:col-span-1 2xl:row-start-auto">
                  <CellLabel>Description</CellLabel>
                  <Controller
                    control={control}
                    name={`charges.${i}.description`}
                    render={({ field }) => (
                      <ChargeDescription
                        aria-label={`Charge description, line ${i + 1}`}
                        aria-invalid={e?.description ? true : undefined}
                        value={field.value ?? ""}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        placeholder="Labour Charge or your own"
                      />
                    )}
                  />
                  <Err message={e?.description?.message} />
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>Amount (₹)</CellLabel>
                  <Input aria-label={`Amount in rupees, line ${i + 1}`} aria-invalid={e?.unitPrice ? true : undefined} {...register(`charges.${i}.unitPrice`)} inputMode="decimal" className="tabular-nums" placeholder="0" />
                  <Err message={e?.unitPrice?.message} />
                </div>
                <div className="flex flex-col gap-1">
                  <CellLabel>GST</CellLabel>
                  <Controller
                    control={control}
                    name={`charges.${i}.taxRate`}
                    render={({ field }) => <SelectInput aria-label={`GST rate, line ${i + 1}`} value={field.value} onChange={field.onChange} onBlur={field.onBlur} options={rateOptions(field.value)} disabled={!withGst} />}
                  />
                </div>
                <p className="flex h-10 items-center self-end text-sm tabular-nums 2xl:justify-end 2xl:self-auto">{formatINR(money(l?.unitPrice) / 100)}</p>
                <Button type="button" variant="ghost" size="icon-sm" className="mt-1 justify-self-end" aria-label={`Remove charge line ${i + 1}`} onClick={() => charges.remove(i)}>
                  <Trash2 />
                </Button>
                {body && <BodyFields control={control} list="charges" i={i} />}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 pt-3">
          <Button type="button" variant="outline" size="sm" onClick={() => charges.append({ kind: "labour", description: "", unitPrice: "", taxRate: "1800" })}>
            <Plus />
            Add Charge
          </Button>
        </div>
      </Card>
    </>
  );
}

/** With GST switch, discount and the totals; goes inside the summary card. */
export function SummaryFields({ form, interState }: { form: LinesForm; interState: boolean }) {
  const { control, register, formState } = form;
  const errors = formState.errors;
  const { withGst, discountOk, summary } = useLinesSummary(form, interState);
  const t = summary.totals;
  const row = (label: string, paise: number, opts?: { strong?: boolean; negative?: boolean }) => (
    <div className={opts?.strong ? "flex justify-between border-t border-border pt-2 text-sm font-medium" : "flex justify-between"}>
      <dt className={opts?.strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="tabular-nums">{formatINR((opts?.negative ? -paise : paise) / 100)}</dd>
    </div>
  );

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="with-gst">With GST</Label>
        <Controller control={control} name="withGst" render={({ field }) => <Switch id="with-gst" checked={field.value} onCheckedChange={field.onChange} />} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="discount-value">Discount</Label>
        <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-2">
          <Controller
            control={control}
            name="discountMode"
            render={({ field }) => (
              <SelectInput
                aria-label="Discount type"
                value={field.value}
                onChange={field.onChange}
                options={[
                  { value: "amount", label: "₹" },
                  { value: "percent", label: "%" },
                ]}
              />
            )}
          />
          <Input id="discount-value" aria-invalid={errors.discountValue || !discountOk ? true : undefined} {...register("discountValue")} inputMode="decimal" className="tabular-nums" placeholder="0" />
        </div>
        <Err message={errors.discountValue?.message} />
      </div>

      <dl className="flex flex-col gap-2 border-t border-border pt-4 text-sm">
        {row("Labour", summary.buckets.labour)}
        {row("Parts", summary.buckets.parts)}
        {row("Other", summary.buckets.other)}
        {t.discount > 0 && row("Discount", t.discount, { negative: true })}
        {withGst &&
          (interState ? (
            row("IGST", t.igst)
          ) : (
            <>
              {row("CGST", t.cgst)}
              {row("SGST", t.sgst)}
            </>
          ))}
        {t.roundOff !== 0 && row("Round Off", t.roundOff)}
        {row("Grand Total", t.total, { strong: true })}
      </dl>
      {!withGst && <p className="text-xs text-muted-foreground">Without GST: every line is charged at 0%.</p>}
    </>
  );
}
