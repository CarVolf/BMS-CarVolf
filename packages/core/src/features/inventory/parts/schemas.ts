import { z } from "zod";
import { optionalText, requiredText } from "../../../lib/validation";
import { rupeesToPaise } from "../../../lib/money";
import { fromMilli, toMilli } from "../../../lib/quantity";

export const PART_TYPES = ["part", "consumable", "tool", "other"] as const;
/** Units offered for parts. */
export const PART_UNITS = ["nos", "litre", "can", "set", "pair"] as const;
/** Still accepted so parts saved in kg keep their unit when edited; no longer offered. */
export const LEGACY_PART_UNITS = ["kg"] as const;
const ACCEPTED_UNITS = [...PART_UNITS, ...LEGACY_PART_UNITS] as const;
/** Basis points. */
export const TAX_RATES = [0, 500, 1200, 1800, 2800] as const;

export const PART_TYPE_LABELS: Record<(typeof PART_TYPES)[number], string> = {
  part: "Part",
  consumable: "Consumable",
  tool: "Tool",
  other: "Other",
};

export const STOCK_REASON_LABELS = {
  opening: "Opening Stock",
  purchase_receipt: "Purchase Receipt",
  customer_return: "Customer Return",
  correction: "Correction",
  damaged: "Damaged",
  used_in_service: "Used in Service",
  returned_from_service: "Returned from Service",
  transfer_in: "Transfer In",
  transfer_out: "Transfer Out",
  counter_sale: "Counter Sale",
  supplier_return: "Returned to Supplier",
} as const;
export type StockReasonKey = keyof typeof STOCK_REASON_LABELS;

/** Manual adjustments only; receipts and job card issues have their own flows. */
export const ADJUST_REASONS = {
  add: ["correction", "customer_return"],
  remove: ["damaged", "correction"],
} as const satisfies Record<string, readonly StockReasonKey[]>;

/** Brand picked from the master list, or typed in. */
export const CUSTOM_BRAND = "__custom";

const QTY = /^\d+(\.\d{1,3})?$/;
const RUPEES = /^\d+(\.\d{1,2})?$/;

const cleanRupees = (v: string) => v.replace(/[₹,\s]/g, "");

/** "1,250.50" → 125050 paise; "" → undefined. */
const optionalRupees = z
  .string()
  .optional()
  .transform((v) => cleanRupees(v ?? ""))
  .refine((v) => v === "" || RUPEES.test(v), "Enter an amount in rupees, e.g. 1250 or 1250.50.")
  .transform((v) => (v === "" ? undefined : rupeesToPaise(v)));

const requiredRupees = (label: string) =>
  z
    .string()
    .transform(cleanRupees)
    .refine((v) => v !== "", `Enter the ${label}.`)
    .refine((v) => v === "" || RUPEES.test(v), "Enter an amount in rupees, e.g. 1250 or 1250.50.")
    .transform((v) => rupeesToPaise(v));

/** Non-negative quantity, up to 3 decimals; "" → undefined; normalised ("5.50" → "5.5"). */
const optionalQty = z
  .string()
  .optional()
  .transform((v) => (v ?? "").trim())
  .refine((v) => v === "" || QTY.test(v), "Enter a number with up to 3 decimals.")
  .transform((v) => (v === "" ? undefined : fromMilli(toMilli(v))));

const positiveQty = z
  .string()
  .trim()
  .refine((v) => v !== "", "Enter the quantity.")
  .refine((v) => v === "" || QTY.test(v), "Enter a number with up to 3 decimals.")
  .refine((v) => !QTY.test(v) || toMilli(v) > 0, "Quantity must be more than zero.")
  .transform((v) => fromMilli(toMilli(v)));

const optionalUuid = z.uuid().optional().or(z.literal("").transform(() => undefined));

/** One schema for the part drawer (client) and the actions (server). */
export const partSchema = z
  .object({
    name: requiredText("the part name", 160),
    /** Empty on a new part: the server numbers it (name, brand, make and model prefix + next number, e.g. BPF-BOS-MS-SWI-004). */
    partNumber: z
      .string()
      .trim()
      .max(60, "Keep the part number under 60 characters.")
      .refine((v) => !v || /^[A-Za-z0-9][A-Za-z0-9\-_/.]*$/.test(v), "Use letters, numbers, - _ / or . only.")
      .transform((v) => v.toUpperCase()),
    type: z.enum(PART_TYPES),
    categoryId: optionalUuid,
    brandId: z.string().optional(), // master uuid, CUSTOM_BRAND or ""
    brandCustom: optionalText(80),
    isUniversal: z.boolean(),
    modelIds: z.array(z.uuid()).max(100, "Pick up to 100 models."),
    unit: z.enum(ACCEPTED_UNITS),
    hsnCode: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || /^\d{4,8}$/.test(v), "HSN is 4 to 8 digits.")
      .transform((v) => (v ? v : undefined)),
    taxRate: z.string().refine((v) => (TAX_RATES as readonly number[]).includes(Number(v)), "Pick a GST rate.").transform(Number),
    purchasePrice: optionalRupees,
    // Selling prices are whole rupees: 1,562.50 is saved as 1,563.
    sellingPrice: requiredRupees("selling price").transform((paise) => Math.round(paise / 100) * 100),
    mrp: optionalRupees,
    reorderLevel: optionalQty,
    maxLevel: optionalQty,
    rack: optionalText(20),
    shelf: optionalText(20),
    openingStock: optionalQty,
    /** Left out by apps that don't know about batches: the part keeps what it has. */
    trackBatches: z.boolean().optional(),
    description: optionalText(1000),
  })
  .refine((v) => !v.brandId || v.brandId !== CUSTOM_BRAND || !!v.brandCustom, { path: ["brandCustom"], message: "Enter the brand name." })
  .refine((v) => v.isUniversal || v.modelIds.length > 0, { path: ["modelIds"], message: "Pick the models this part fits, or mark it universal." })
  .refine((v) => v.mrp === undefined || v.sellingPrice <= v.mrp, { path: ["sellingPrice"], message: "Selling price can't be more than MRP." })
  .refine((v) => !v.reorderLevel || !v.maxLevel || toMilli(v.maxLevel) >= toMilli(v.reorderLevel), {
    path: ["maxLevel"],
    message: "Max level must be at least the reorder level.",
  });

export type PartInput = z.input<typeof partSchema>;
export type PartValues = z.output<typeof partSchema>;

export const adjustStockSchema = z
  .object({
    partId: z.uuid("Pick a part."),
    direction: z.enum(["add", "remove"]),
    quantity: positiveQty,
    reason: z.enum(["correction", "customer_return", "damaged"], "Pick a reason."),
    note: optionalText(300),
  })
  .refine((v) => (ADJUST_REASONS[v.direction] as readonly string[]).includes(v.reason), {
    path: ["reason"],
    message: "Pick a reason that matches the adjustment.",
  });

export type AdjustStockInput = z.input<typeof adjustStockSchema>;

type StoredPart = {
  name: string;
  partNumber: string;
  type: (typeof PART_TYPES)[number];
  categoryId: string | null;
  garageCategoryId?: string | null;
  brandId: string | null;
  garageBrandId?: string | null;
  brand: string | null;
  isUniversal: boolean;
  unit: string;
  hsnCode: string | null;
  taxRate: number;
  purchasePrice: number | null;
  sellingPrice: number;
  mrp: number | null;
  reorderLevel: string | null;
  maxLevel: string | null;
  description: string | null;
  trackBatches?: boolean;
};

const paiseInput = (p: number | null) => (p == null ? "" : (p / 100).toFixed(2).replace(/\.00$/, ""));
const qtyInput = (q: string | null) => (q == null ? "" : fromMilli(toMilli(q)));

/** Default markup on a new part: selling price = purchase price + 25%. */
export const DEFAULT_MARKUP_PERCENT = 25;

/** "1000" → "1250"; "799.50" → "999.38". Null when the purchase price isn't an amount yet. */
export function suggestedSellingPrice(purchase: string): string | null {
  const v = cleanRupees(purchase ?? "");
  if (!RUPEES.test(v) || Number(v) <= 0) return null;
  const paise = Math.round(Number(v) * 100);
  // Rounded to whole rupees, like every selling price.
  return paiseInput(Math.max(100, Math.round((paise * (100 + DEFAULT_MARKUP_PERCENT)) / 10000) * 100));
}

/** A stored part → drawer values (edit mode). */
export function partToInput(p: StoredPart, modelIds: string[], location: { rack: string | null; shelf: string | null } | null): PartInput {
  return {
    name: p.name,
    partNumber: p.partNumber,
    type: p.type,
    categoryId: p.categoryId ?? p.garageCategoryId ?? "",
    brandId: p.brandId ?? p.garageBrandId ?? (p.brand ? CUSTOM_BRAND : ""),
    brandCustom: p.brandId || p.garageBrandId ? "" : (p.brand ?? ""),
    isUniversal: p.isUniversal,
    modelIds,
    unit: (ACCEPTED_UNITS as readonly string[]).includes(p.unit) ? (p.unit as PartInput["unit"]) : "nos",
    hsnCode: p.hsnCode ?? "",
    taxRate: String(p.taxRate),
    purchasePrice: paiseInput(p.purchasePrice),
    sellingPrice: paiseInput(p.sellingPrice),
    mrp: paiseInput(p.mrp),
    reorderLevel: qtyInput(p.reorderLevel),
    maxLevel: qtyInput(p.maxLevel),
    rack: location?.rack ?? "",
    shelf: location?.shelf ?? "",
    openingStock: "",
    trackBatches: p.trackBatches ?? false,
    description: p.description ?? "",
  };
}

/** Parts one bulk delete takes at most. */
export const BULK_DELETE_LIMIT = 1000;
