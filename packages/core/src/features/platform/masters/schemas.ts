import { z } from "zod";
import { gstin } from "../../../lib/validation";
import { optionCode } from "../../vehicles/options";

/*
 * Shared master data (platform console). Schemas run in the dialog (React Hook Form) and
 * again in the server action, so client and server validate the same way.
 */

export const MASTER_STATUSES = ["active", "inactive", "upcoming"] as const;
export type MasterStatus = (typeof MASTER_STATUSES)[number];

/** Body types seen in the master (stored lower-case; the column is an open list). */
export const BODY_TYPES = ["hatchback", "sedan", "crossover", "suv", "luxury suv", "muv", "pickup", "van", "coupe", "convertible", "sports car"] as const;
export const bodyTypeLabel = (v: string | null | undefined) =>
  !v ? "—" : v === "suv" || v === "muv" ? v.toUpperCase() : v === "luxury suv" ? "Luxury SUV" : v.replace(/\b\w/g, (c) => c.toUpperCase());

/** GST slabs in basis points. */
export const GST_RATES = [0, 500, 1200, 1800, 2800, 4000] as const;
export const formatRate = (bp: number | null | undefined) => (bp == null ? "—" : `${bp / 100}%`);

const name = (what: string, max = 80) =>
  z
    .string()
    .trim()
    .min(1, `Enter the ${what}.`)
    .max(max, `Keep the ${what} under ${max} characters.`)
    .transform((s) => s.replace(/\s+/g, " "));
const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .optional()
    .transform((s) => (s ? s : null));
const uuid = (message: string) => z.uuid(message);
const status = z.enum(MASTER_STATUSES, { message: "Choose a status." });
const gstRate = z.coerce.number().refine((v) => (GST_RATES as readonly number[]).includes(v), "Choose a GST rate.");

// ---------- Vehicles ----------

export const makeSchema = z.object({
  name: name("manufacturer name", 60),
  segment: optionCode("Choose a segment."),
  country: optionalText(60, "Keep the country under 60 characters."),
  status,
});
export type MakeInput = z.input<typeof makeSchema>;

export const modelSchema = z.object({
  makeId: uuid("Choose the manufacturer."),
  name: name("model name", 60),
  bodyType: z
    .string()
    .optional()
    .transform((s) => (s ? s : null))
    .refine((s) => s === null || (BODY_TYPES as readonly string[]).includes(s), "Choose a body type."),
  launchYear: z
    .string()
    .trim()
    .optional()
    .transform((s) => (s ? Number(s) : null))
    .refine((n) => n === null || (Number.isInteger(n) && n >= 1950 && n <= 2100), "Enter a year between 1950 and 2100."),
  status,
});
export type ModelInput = z.input<typeof modelSchema>;

export const variantSchema = z.object({
  modelId: uuid("Choose the model."),
  name: name("variant name", 80),
  fuel: optionCode("Choose the fuel."),
  transmission: optionCode("Choose the transmission."),
  engineCc: z
    .string()
    .trim()
    .optional()
    .transform((s) => (s ? Number(s) : null))
    .refine((n) => n === null || (Number.isInteger(n) && n > 0 && n <= 10000), "Enter the engine size in cc, e.g. 1197."),
  status,
});
export type VariantInput = z.input<typeof variantSchema>;

// ---------- Vehicle options (fuel types, transmissions, segments) ----------

/** Master lists a Super Admin can clear with "Delete All" (delete-all.ts). */
export const DELETE_ALL_KINDS = [
  "services",
  "facilities",
  "makes",
  "models",
  "variants",
  "fuel",
  "transmission",
  "segment",
  "states",
  "cities",
  "partCategories",
  "partBrands",
  "inventory",
] as const;
export type DeleteAllKind = (typeof DELETE_ALL_KINDS)[number];

/** What the Super Admin types to confirm a "Delete All". */
export const DELETE_ALL_PHRASE = "DELETE ALL";

export const VEHICLE_OPTION_KINDS = ["fuel", "transmission", "segment"] as const;
export type VehicleOptionKind = (typeof VEHICLE_OPTION_KINDS)[number];

export const vehicleOptionSchema = z.object({
  name: name("name", 40),
  status: z.enum(["active", "inactive"], { message: "Choose a status." }),
});
export type VehicleOptionInput = z.input<typeof vehicleOptionSchema>;

/** "Plug-in Hybrid" → "plug_in_hybrid": the code stored on records, fixed once created. */
export const optionCodeFrom = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

// ---------- Services ----------

export const categorySchema = z.object({ name: name("category name", 60) });
export type CategoryInput = z.input<typeof categorySchema>;

export const TIME_UNITS = ["min", "hr"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

/** "90" min → 90; "1.5" hr → 90. Null when it isn't a number or doesn't come to whole minutes. */
export function toMinutes(value: string, unit: TimeUnit): number | null {
  const s = value.trim();
  if (unit === "min") return /^\d+$/.test(s) ? Number(s) : null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const m = Number(s) * 60;
  return Number.isInteger(Math.round(m * 1000) / 1000) ? Math.round(m) : null;
}

/** How the form shows a stored time: whole hours in hours, anything else in minutes. */
export function timeForForm(minutes: number): { minutes: string; timeUnit: TimeUnit } {
  return minutes >= 60 && minutes % 60 === 0 ? { minutes: String(minutes / 60), timeUnit: "hr" } : { minutes: String(minutes), timeUnit: "min" };
}

/** One part type a master service uses: a shared part category and how many (3 decimals at most). */
export const masterPartSchema = z.object({
  partCategoryId: uuid("Choose the part type."),
  quantity: z
    .string()
    .trim()
    .refine((s) => /^\d{1,6}(\.\d{1,3})?$/.test(s) && Number(s) > 0, "Enter a quantity above 0, e.g. 1 or 3.5."),
});
export type MasterPartInput = z.input<typeof masterPartSchema>;

export const serviceSchema = z.object({
  categoryId: uuid("Choose the category."),
  name: name("service name", 100),
  description: optionalText(300, "Keep the description under 300 characters."),
  sacCode: z
    .string()
    .trim()
    .optional()
    .transform((s) => (s ? s : null))
    .refine((s) => s === null || /^\d{4,8}$/.test(s), "SAC is 4 to 8 digits, e.g. 9987."),
  /** Rupees as typed; stored in paise. */
  price: z
    .string()
    .trim()
    .min(1, "Enter the default price.")
    .refine((s) => /^\d{1,7}(\.\d{1,2})?$/.test(s.replace(/,/g, "")), "Enter an amount in rupees, e.g. 1499 or 1499.50."),
  /** The time as typed, in `timeUnit`; stored as whole minutes. */
  minutes: z.string().trim().min(1, "Enter the time."),
  timeUnit: z.enum(TIME_UNITS).default("min"),
  taxRate: gstRate,
  status,
  /** Part types the service uses; garages pick their own stock part for each. */
  parts: z.array(masterPartSchema).max(20, "Keep it to 20 part types.").default([]),
})
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.parts.forEach((p, i) => {
      if (seen.has(p.partCategoryId)) ctx.addIssue({ code: "custom", path: ["parts", i, "partCategoryId"], message: "This part type is already listed." });
      seen.add(p.partCategoryId);
    });
    const total = toMinutes(v.minutes, v.timeUnit);
    if (total === null) ctx.addIssue({ code: "custom", path: ["minutes"], message: v.timeUnit === "hr" ? "Enter hours as a number, e.g. 2 or 1.5." : "Enter whole minutes, e.g. 45." });
    else if (total < 5 || total > 14400) ctx.addIssue({ code: "custom", path: ["minutes"], message: "Enter a time between 5 minutes and 240 hours." });
  })
  .transform(({ timeUnit, ...v }) => ({ ...v, minutes: toMinutes(v.minutes, timeUnit)! }));
export type ServiceInput = z.input<typeof serviceSchema>;

/** Plans → Plan Services: tick or clear a set of services (the rows on screen) for one plan. */
export const bulkPlanServicesSchema = z.object({
  planId: uuid("This plan no longer exists."),
  serviceIds: z.array(z.uuid()).min(1, "No services to change.").max(500, "Change at most 500 services at a time."),
  enabled: z.boolean(),
});
export type BulkPlanServicesInput = z.input<typeof bulkPlanServicesSchema>;

export const OVERRIDE_FIELDS = ["price", "minutes"] as const;
export const bulkResetSchema = z.object({
  serviceId: uuid("Unknown service."),
  garageIds: z.array(z.uuid()).min(1, "Select at least one garage.").max(500, "Reset at most 500 garages at a time."),
  fields: z.array(z.enum(OVERRIDE_FIELDS)).min(1, "Choose price, time or both."),
});
export type BulkResetInput = z.input<typeof bulkResetSchema>;

// ---------- Locations ----------

export const stateSchema = z.object({
  name: name("state name", 60),
  code: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase())
    .refine((s) => /^[A-Z]{2}$/.test(s), "The RTO code is two letters, e.g. RJ."),
  gstCode: z
    .string()
    .trim()
    .refine((s) => /^\d{2}$/.test(s) && Number(s) >= 1 && Number(s) <= 99, "The GST state code is two digits, e.g. 08."),
  isUnionTerritory: z.boolean(),
});
export type StateInput = z.input<typeof stateSchema>;

export const citySchema = z.object({ stateId: uuid("Choose the state."), name: name("city name", 60) });
export type CityInput = z.input<typeof citySchema>;

// ---------- Parts ----------

export const partCategorySchema = z.object({
  name: name("category name", 60),
  hsnCode: z
    .string()
    .trim()
    .optional()
    .transform((s) => (s ? s : null))
    .refine((s) => s === null || /^\d{4,8}$/.test(s), "HSN is 4 to 8 digits, e.g. 8708."),
  defaultTaxRate: z
    .string()
    .optional()
    .transform((s) => (s ? Number(s) : null))
    .refine((n) => n === null || (GST_RATES as readonly number[]).includes(n), "Choose a GST rate."),
});
export type PartCategoryInput = z.input<typeof partCategorySchema>;

export const partBrandSchema = z.object({ name: name("brand name", 60), isOem: z.boolean() });
export type PartBrandInput = z.input<typeof partBrandSchema>;

export const facilitySchema = z.object({ name: name("facility name", 60) });
export type FacilityInput = z.input<typeof facilitySchema>;

export const INSURER_KINDS = ["insurer", "tpa"] as const;
export const INSURER_KIND_LABELS: Record<(typeof INSURER_KINDS)[number], string> = { insurer: "Insurer", tpa: "TPA" };

/** An insurer or a TPA, with one GST registration per state. The state is the GSTIN's first two digits. */
export const insurerSchema = z.object({
  name: name("name", 120),
  kind: z.enum(INSURER_KINDS),
  isActive: z.boolean(),
  offices: z
    .array(z.object({ gstin, address: z.string().trim().max(300, "Keep the address under 300 characters.").transform((v) => v || null) }))
    .max(40, "Keep it to one registration per state.")
    .superRefine((list, ctx) => {
      const seen = new Set<string>();
      list.forEach((o, i) => {
        const code = o.gstin.slice(0, 2);
        if (seen.has(code)) ctx.addIssue({ code: "custom", path: [i, "gstin"], message: "There is already a registration for this state." });
        seen.add(code);
      });
    }),
});
export type InsurerInput = z.input<typeof insurerSchema>;
export type InsurerValues = z.output<typeof insurerSchema>;

/** "1,499.50" → 149950 paise, integer maths only. */
export function rupeesInputToPaise(input: string): number {
  const [whole = "0", frac = ""] = input.replace(/,/g, "").trim().split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

export const paiseToRupeesInput = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));

// ---------- Inventory Master ----------

export const INVENTORY_TYPES = ["part", "consumable", "tool", "other"] as const;
export const INVENTORY_UNITS = ["nos", "litre", "can", "set", "pair"] as const;

const RUPEES = /^\d+(\.\d{1,2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** "1,250.50" → 125050 paise; "" → null. */
const rupees = z
  .string()
  .optional()
  .transform((v) => (v ?? "").replace(/[₹,\s]/g, ""))
  .refine((v) => v === "" || RUPEES.test(v), "Enter an amount in rupees, e.g. 1250 or 1250.50.")
  .transform((v) => (v === "" ? null : Math.round(Number(v) * 100)));

const inventoryItemFields = z.object({
    /** Empty on a new item: the server numbers it (CV- + category prefix + next number, e.g. CV-FIL-001). */
    partNumber: z
      .string()
      .trim()
      .max(60, "Keep the part number under 60 characters.")
      .refine((v) => !v || /^[A-Za-z0-9][A-Za-z0-9\-_/.]*$/.test(v), "Use letters, numbers, - _ / or . only.")
      .transform((v) => v.toUpperCase()),
    name: name("item name", 160),
    type: z.enum(INVENTORY_TYPES, { message: "Choose a type." }),
    categoryId: z
      .string()
      .optional()
      .transform((s) => (s ? s : null))
      .refine((s) => s === null || UUID.test(s), "Choose a category."),
    brandId: z
      .string()
      .optional()
      .transform((s) => (s ? s : null))
      .refine((s) => s === null || UUID.test(s), "Choose a brand."),
    unit: z.enum(INVENTORY_UNITS, { message: "Choose a unit." }),
    hsnCode: z
      .string()
      .trim()
      .optional()
      .transform((s) => (s ? s : null))
      .refine((s) => s === null || /^\d{4,8}$/.test(s), "HSN is 4 to 8 digits, e.g. 8708."),
    taxRate: gstRate,
    mrp: rupees,
    sellingPrice: rupees,
    isUniversal: z.boolean(),
    modelIds: z.array(z.uuid()).max(100, "Pick up to 100 models."),
    isActive: z.boolean(),
    description: optionalText(1000, "Keep the description under 1,000 characters."),
});

const priceRule = <T extends { mrp: number | null; sellingPrice: number | null }>(v: T) => v.mrp === null || v.sellingPrice === null || v.sellingPrice <= v.mrp;
const PRICE_RULE = { path: ["sellingPrice"], message: "Suggested price can't be more than MRP." };

export const inventoryItemSchema = inventoryItemFields
  .refine((v) => v.isUniversal || v.modelIds.length > 0, { path: ["modelIds"], message: "Pick the models this item fits, or mark it universal." })
  .refine(priceRule, PRICE_RULE);
export type InventoryItemInput = z.input<typeof inventoryItemSchema>;

/**
 * An import row updating an existing item: a blank Fits Models keeps the fits it has, so the
 * fits-or-universal rule is checked by the import only for new items.
 */
export const inventoryItemUpdateSchema = inventoryItemFields.refine(priceRule, PRICE_RULE);
