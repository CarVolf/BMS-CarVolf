import { z } from "zod";

import { BODY_ACTIONS, BODY_PANELS, type BodyAction, type BodyPanel } from "../../config/body-panels";
import { RWR_REASONS } from "../../config/checklists";
import { documentTotals, lineAmounts, rupeesToPaise, type DocumentTotals } from "../../lib/money";
import { fromMilli, toMilli } from "../../lib/quantity";
import { optionalText } from "../../lib/validation";

/*
 * Estimate shapes shared by the builder (client), the actions and the service (server), plus
 * the pure money maths. No server imports.
 *
 * Money is paise, tax rates basis points. A document-level discount is spread across the lines
 * pro rata (largest remainder, so the shares add up exactly) and GST is charged on the
 * discounted value of each line.
 */

export const ESTIMATE_STATUSES = ["draft", "sent", "approved", "rejected"] as const;
export type EstimateStatus = (typeof ESTIMATE_STATUSES)[number];
/** What the screens show: a sent estimate past its validity reads "Expired" (derived, never stored). */
export type EstimateDisplayStatus = EstimateStatus | "expired";

/** Filters on the list, in the order shown. */
export const ESTIMATE_FILTERS = ["draft", "sent", "expired", "approved", "rejected"] as const satisfies readonly EstimateDisplayStatus[];

export function displayStatus(e: { status: EstimateStatus; validUntil: Date | string | null }, now: Date): EstimateDisplayStatus {
  if (e.status === "sent" && e.validUntil && new Date(e.validUntil).getTime() < now.getTime()) return "expired";
  return e.status;
}

/** Sent, approved and rejected estimates are kept as they were; editing them makes a new version. */
export function editCreatesVersion(status: EstimateStatus): boolean {
  return status !== "draft";
}

export type RejectReason = keyof typeof RWR_REASONS;
export const REJECT_REASONS = Object.keys(RWR_REASONS) as RejectReason[];

// ---------- Form ----------

const rupees = (label: string) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      const clean = v.replace(/[₹,\s]/g, "");
      if (!/^\d+(\.\d{1,2})?$/.test(clean)) {
        ctx.addIssue({ code: "custom", message: `Enter the ${label} in rupees, e.g. 450 or 450.50.` });
        return z.NEVER;
      }
      return rupeesToPaise(clean);
    });

const taxRateBp = z
  .string()
  .trim()
  .refine((v) => /^\d{1,4}$/.test(v) && Number(v) <= 10_000, "Choose a GST rate.")
  .transform(Number);

const positiveQty = z
  .string()
  .trim()
  .refine((v) => /^\d+(\.\d{1,3})?$/.test(v) && toMilli(v) > 0, "Enter a quantity above 0 (up to 3 decimals).")
  .transform((v) => fromMilli(toMilli(v)));

const optionalMinutes = z
  .string()
  .trim()
  .optional()
  .transform((v, ctx) => {
    if (!v) return null;
    if (!/^\d{1,4}$/.test(v)) {
      ctx.addIssue({ code: "custom", message: "Enter whole minutes." });
      return z.NEVER;
    }
    return Number(v);
  });

const description = z.string().trim().max(200, "Keep it under 200 characters.");

/** Body Shop lines: which panel and what is done to it. Left out by other jobs and older clients. */
const bodyShape = {
  panel: z.enum(Object.keys(BODY_PANELS) as [BodyPanel, ...BodyPanel[]]).or(z.literal("").transform(() => undefined)).optional(),
  bodyAction: z.enum(Object.keys(BODY_ACTIONS) as [BodyAction, ...BodyAction[]]).or(z.literal("").transform(() => undefined)).optional(),
};

export const serviceLineSchema = z
  .object({
    /** true = typed by hand; false = picked from the garage's service catalogue. */
    custom: z.boolean(),
    garageServiceId: z.string().trim(),
    description,
    minutes: optionalMinutes,
    unitPrice: rupees("price"),
    taxRate: taxRateBp,
    ...bodyShape,
  })
  .superRefine((v, ctx) => {
    if (!v.custom && !/^[0-9a-f-]{36}$/i.test(v.garageServiceId)) ctx.addIssue({ code: "custom", path: ["garageServiceId"], message: "Choose a service." });
    if (!v.description) ctx.addIssue({ code: "custom", path: ["description"], message: "Enter the service name." });
  });

/** A catalogue part (partId), or an outside part typed by name (partId ""): billed, not taken from stock. */
export const partLineSchema = z
  .object({
    partId: z.union([z.uuid("Choose a part from the list, or type its name."), z.literal("")]),
    description,
    quantity: positiveQty,
    unitPrice: rupees("price"),
    taxRate: taxRateBp,
    ...bodyShape,
  })
  .superRefine((v, ctx) => {
    if (!v.partId && !v.description) ctx.addIssue({ code: "custom", path: ["partId"], message: "Choose a part, or type its name." });
  });

export const CHARGE_KINDS = ["labour", "other"] as const;
export const CHARGE_KIND_LABELS: Record<(typeof CHARGE_KINDS)[number], string> = { labour: "Labour", other: "Other" };

export const chargeLineSchema = z.object({
  kind: z.enum(CHARGE_KINDS),
  description: description.min(1, "Describe the charge, e.g. Towing or Diagnosis."),
  unitPrice: rupees("amount"),
  taxRate: taxRateBp,
  ...bodyShape,
});

export const DISCOUNT_MODES = ["amount", "percent"] as const;

/** Services, parts, charges, discount and GST: shared by estimates and Create Job Card. */
export const linesShape = {
  services: z.array(serviceLineSchema).max(100),
  parts: z.array(partLineSchema).max(100),
  charges: z.array(chargeLineSchema).max(50),
  discountMode: z.enum(DISCOUNT_MODES),
  discountValue: z.string().trim(),
  withGst: z.boolean(),
  notes: optionalText(2000),
};
type LinesShapeValues = z.output<z.ZodObject<typeof linesShape>>;

/**
 * Line rules for a document (the noun goes in the messages): no duplicates, a valid discount
 * that isn't more than the subtotal, and optionally at least one line.
 */
export function checkLines(v: LinesShapeValues, ctx: z.RefinementCtx, opts: { noun: string; requireOne: boolean }) {
  const noun = opts.noun;
  if (opts.requireOne && v.services.length + v.parts.length + v.charges.length === 0) {
    ctx.addIssue({ code: "custom", path: ["services"], message: "Add at least one service, part or charge." });
  }
  const seen = new Set<string>();
  // The same work on two panels is two lines.
  const on = (l: { panel?: string }) => (l.panel ? `@${l.panel}` : "");
  v.services.forEach((s, i) => {
    const key = s.custom ? `desc:${s.description.toLowerCase()}${on(s)}` : `svc:${s.garageServiceId}${on(s)}`;
    if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["services", i, s.custom ? "description" : "garageServiceId"], message: `This service is already on the ${noun}.` });
    seen.add(key);
  });
  v.parts.forEach((p, i) => {
    const key = p.partId ? `part:${p.partId}${on(p)}` : `partdesc:${p.description.toLowerCase()}${on(p)}`;
    if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["parts", i, "partId"], message: `This part is already on the ${noun}. Change that line's quantity instead.` });
    seen.add(key);
  });
  v.charges.forEach((c, i) => {
    const key = `${c.kind}:${c.description.toLowerCase()}${on(c)}`;
    if (seen.has(key)) ctx.addIssue({ code: "custom", path: ["charges", i, "description"], message: `This charge is already on the ${noun}.` });
    seen.add(key);
  });
  const d = parseDiscount(v.discountMode, v.discountValue);
  if (d === null) {
    ctx.addIssue({ code: "custom", path: ["discountValue"], message: v.discountMode === "percent" ? "Enter a percentage up to 100, e.g. 10 or 7.5." : "Enter the discount in rupees, e.g. 500." });
    return;
  }
  if (v.discountMode === "amount" && d > subtotalOf(formLines(v))) {
    ctx.addIssue({ code: "custom", path: ["discountValue"], message: `The discount is more than the ${noun} before tax.` });
  }
}

export const estimateSchema = z
  .object({
    ...linesShape,
    /** draft = Save as Draft; send = Save & Send. */
    intent: z.enum(["draft", "send"]),
  })
  .superRefine((v, ctx) => checkLines(v, ctx, { noun: "estimate", requireOne: true }));

export type EstimateInput = z.input<typeof estimateSchema>;
export type EstimateValues = z.output<typeof estimateSchema>;
export type ServiceLineInput = z.input<typeof serviceLineSchema>;
export type PartLineInput = z.input<typeof partLineSchema>;
export type ChargeLineInput = z.input<typeof chargeLineSchema>;

export const rejectSchema = z
  .object({
    reason: z.enum(REJECT_REASONS as [RejectReason, ...RejectReason[]], { error: "Choose a reason." }),
    note: optionalText(500),
  })
  .superRefine((v, ctx) => {
    if (v.reason === "other" && !v.note) ctx.addIssue({ code: "custom", path: ["note"], message: "Add a note for the reason." });
  });
export type RejectInput = z.input<typeof rejectSchema>;

// ---------- Lines and money ----------

export type LineKind = "service" | "part" | "labour" | "other";

/** One estimate line before pricing. Amounts in paise, quantity a decimal string. */
export type EstimateLineDraft = {
  kind: LineKind;
  garageServiceId: string | null;
  partId: string | null;
  description: string;
  quantity: string;
  unitPrice: number;
  /** Basis points, as chosen. Ignored (charged at 0) when the estimate is without GST. */
  taxRate: number;
  minutes: number | null;
  /** Body Shop lines only; dropped when the job is for another line. */
  panel?: BodyPanel | null;
  bodyAction?: BodyAction | null;
};

export type PricedEstimateLine = EstimateLineDraft & {
  /** The line's share of the document discount, paise. */
  discount: number;
  /** Rate actually charged: 0 without GST. */
  chargedRate: number;
  taxableAmount: number;
  taxAmount: number;
  total: number;
};

/** Only when set, so other jobs' lines look as they always have. */
const bodyOf = (l: { panel?: BodyPanel; bodyAction?: BodyAction }) => ({ ...(l.panel ? { panel: l.panel } : {}), ...(l.bodyAction ? { bodyAction: l.bodyAction } : {}) });

/** Services first, then parts, then labour/other charges: the order on the estimate and the job card. */
export function formLines(v: Pick<EstimateValues, "services" | "parts" | "charges">): EstimateLineDraft[] {
  return [
    ...v.services.map((s) => ({
      kind: "service" as const,
      garageServiceId: s.custom ? null : s.garageServiceId,
      partId: null,
      description: s.description,
      quantity: "1",
      unitPrice: s.unitPrice,
      taxRate: s.taxRate,
      minutes: s.minutes,
      ...bodyOf(s),
    })),
    ...v.parts.map((p) => ({
      kind: "part" as const,
      garageServiceId: null,
      partId: p.partId || null,
      description: p.description,
      quantity: p.quantity,
      unitPrice: p.unitPrice,
      taxRate: p.taxRate,
      minutes: null,
      ...bodyOf(p),
    })),
    ...v.charges.map((c) => ({
      kind: c.kind,
      garageServiceId: null,
      partId: null,
      description: c.description,
      quantity: "1",
      unitPrice: c.unitPrice,
      taxRate: c.taxRate,
      minutes: null,
      ...bodyOf(c),
    })),
  ];
}

const qtyNumber = (q: string) => toMilli(q) / 1000;

/** Quantity × price, rounded exactly as lineAmounts/documentTotals do. */
export function lineGross(l: { quantity: string; unitPrice: number }): number {
  return lineAmounts({ quantity: qtyNumber(l.quantity), unitPrice: l.unitPrice }).taxableAmount;
}

export function subtotalOf(lines: { quantity: string; unitPrice: number }[]): number {
  return lines.reduce((s, l) => s + lineGross(l), 0);
}

/**
 * Parse the discount box. Amount mode → paise; percent mode → basis points (10.5% = 1050).
 * Blank = 0. Returns null when it isn't a valid number.
 */
export function parseDiscount(mode: (typeof DISCOUNT_MODES)[number], value: string | undefined): number | null {
  const v = (value ?? "").replace(/[₹,%\s]/g, "");
  if (!v) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  if (mode === "amount") return rupeesToPaise(v);
  const bp = Math.round(Number(v) * 100);
  return bp <= 10_000 ? bp : null;
}

/** Discount in paise for a subtotal; percentages round to the paisa. Never more than the subtotal. */
export function resolveDiscount(subtotal: number, mode: (typeof DISCOUNT_MODES)[number], value: string | undefined): number {
  const d = parseDiscount(mode, value) ?? 0;
  const paise = mode === "amount" ? d : Math.round((subtotal * d) / 10_000);
  return Math.min(Math.max(paise, 0), subtotal);
}

/**
 * Split a discount across lines in proportion to their gross amounts. Largest remainder: each
 * line gets the floor of its exact share, then the leftover paise go to the largest
 * fractional parts (earlier lines win ties), so the shares always sum to the discount and no
 * line is discounted below zero. BigInt keeps gross × discount exact.
 */
export function distributeDiscount(grosses: number[], discount: number): number[] {
  const total = grosses.reduce((s, g) => s + g, 0);
  if (discount <= 0 || total <= 0) return grosses.map(() => 0);
  const d = BigInt(Math.min(discount, total));
  const t = BigInt(total);
  const shares = grosses.map((g) => {
    const exact = BigInt(g) * d;
    return { share: exact / t, rem: exact % t };
  });
  let left = Number(d - shares.reduce((s, x) => s + x.share, BigInt(0)));
  const order = shares.map((s, i) => ({ i, rem: s.rem })).sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  const out = shares.map((s) => Number(s.share));
  for (const { i, rem } of order) {
    if (left <= 0) break;
    if (rem === BigInt(0)) continue;
    out[i]! += 1;
    left--;
  }
  return out;
}

export type EstimateBuckets = { labour: number; parts: number; other: number };

export type PricedEstimate = {
  lines: PricedEstimateLine[];
  totals: DocumentTotals;
  /** Gross before discount: services + labour, parts, other charges. */
  buckets: EstimateBuckets;
};

/** Price every line and the document. `discount` in paise (already resolved). */
export function priceEstimate(lines: EstimateLineDraft[], opts: { discount: number; withGst: boolean; interState: boolean }): PricedEstimate {
  const grosses = lines.map(lineGross);
  const shares = distributeDiscount(grosses, opts.discount);
  const priced = lines.map((l, i) => {
    const chargedRate = opts.withGst ? l.taxRate : 0;
    const a = lineAmounts({ quantity: qtyNumber(l.quantity), unitPrice: l.unitPrice, discount: shares[i]!, taxRate: chargedRate });
    return { ...l, discount: shares[i]!, chargedRate, taxableAmount: a.taxableAmount, taxAmount: a.taxAmount, total: a.total };
  });
  const totals = documentTotals(
    priced.map((l) => ({ quantity: qtyNumber(l.quantity), unitPrice: l.unitPrice, discount: l.discount, taxRate: l.chargedRate })),
    opts.interState,
  );
  return { lines: priced, totals, buckets: bucketsOf(lines) };
}

export function bucketsOf(lines: { kind: LineKind; quantity: string; unitPrice: number }[]): EstimateBuckets {
  const b = { labour: 0, parts: 0, other: 0 };
  for (const l of lines) {
    const g = lineGross(l);
    if (l.kind === "part") b.parts += g;
    else if (l.kind === "other") b.other += g;
    else b.labour += g;
  }
  return b;
}

/** Totals for a saved estimate's lines (discount already on each line). */
export function savedTotals(lines: { quantity: string; unitPrice: number; discount: number; taxRate: number }[], interState: boolean): DocumentTotals {
  return documentTotals(
    lines.map((l) => ({ quantity: qtyNumber(l.quantity), unitPrice: l.unitPrice, discount: l.discount, taxRate: l.taxRate })),
    interState,
  );
}

/** Customer and garage GSTINs in different states → IGST. Unknown either side → CGST + SGST. */
export function isInterState(customerGstin: string | null | undefined, garageGstin: string | null | undefined): boolean {
  if (!customerGstin || !garageGstin) return false;
  return customerGstin.slice(0, 2) !== garageGstin.slice(0, 2);
}

/** Paise → the rupee string the form edits (45050 → "450.50", 45000 → "450"). */
export function paiseToInput(paise: number | null | undefined): string {
  if (paise == null) return "";
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

/** Estimate number with its version: "CVG001_0012", "CVG001_0012 v2". */
export function estimateLabel(number: string, version: number): string {
  return version > 1 ? `${number} v${version}` : number;
}
