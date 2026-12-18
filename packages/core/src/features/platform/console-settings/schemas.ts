import { z } from "zod";
import { PLATFORM_AREAS, type PlatformArea } from "@bms-carvolf/config/modules";
import { parseDepartments, taxRateSchema, TAX_RATE_OPTIONS } from "../../settings/settings-schemas";

/*
 * Console Settings (Super Admin only). Stored in platform_setting under these keys; anything
 * missing reads as the defaults below, so a fresh database behaves as before.
 */
/* The old "admin_departments" row (Console Settings → Departments, removed) may still exist; nothing reads it. */
export const CONSOLE_KEYS = {
  paymentMethods: "payment_methods",
  taxDefaults: "default_tax_rates",
  documentDefaults: "document_defaults",
  alertDefaults: "alert_defaults",
} as const;

export const DEFAULT_PAYMENT_METHODS = ["UPI", "Cash", "Card", "Bank Transfer", "Cheque"];
export type TaxDefault = { category: string; hsnSac: string | null; rate: number; isDefault: boolean };
export const DEFAULT_TAX_RATES: TaxDefault[] = [
  { category: "Labour & Service Charges", hsnSac: "998714", rate: 1800, isDefault: true },
  { category: "Spare Parts", hsnSac: "8708", rate: 1800, isDefault: false },
  { category: "Lubricants & Oils", hsnSac: "2710", rate: 1800, isDefault: false },
  { category: "Batteries", hsnSac: "8507", rate: 1800, isDefault: false },
  { category: "Tyres", hsnSac: "4011", rate: 1800, isDefault: false },
];

/** A list edited one name per line (payment methods). */
export const nameListSchema = (noun: string, max: number) =>
  z.object({
    items: z
      .string()
      .transform((v) => parseDepartments(v.split("\n")))
      .refine((list) => list.length > 0, `Keep at least one ${noun}.`)
      .refine((list) => list.every((d) => d.length <= 60), `Keep each ${noun} under 60 characters.`)
      .refine((list) => list.length <= max, `Keep it to ${max} or fewer.`),
  });
export type NameListInput = { items: string };

export function parseNameList(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) ? parseDepartments(value) : fallback;
}

export const taxDefaultsSchema = z.object({
  rates: z
    .array(taxRateSchema)
    .min(1, "Keep at least one tax category.")
    .max(30, "Keep it to 30 categories or fewer.")
    .refine((rows) => rows.filter((r) => r.isDefault).length === 1, "Mark exactly one category as the default.")
    .refine((rows) => new Set(rows.map((r) => r.category.toLowerCase())).size === rows.length, "Each category name must be different."),
});
export type TaxDefaultsInput = z.input<typeof taxDefaultsSchema>;

export function parseTaxDefaults(value: unknown): TaxDefault[] {
  const r = taxDefaultsSchema.safeParse({ rates: value });
  return r.success ? r.data.rates.map((x) => ({ ...x, hsnSac: x.hsnSac ?? null })) : DEFAULT_TAX_RATES;
}

export { TAX_RATE_OPTIONS };

// ---------- Console roles ----------

const AREA_KEYS = PLATFORM_AREAS.map((a) => a.key) as [PlatformArea, ...PlatformArea[]];

export const consoleRoleSchema = z.object({
  name: z.string().trim().min(2, "Enter the role name.").max(60, "Keep the name under 60 characters."),
  description: z
    .string()
    .trim()
    .max(200, "Keep the description under 200 characters.")
    .optional()
    .transform((v) => v || null),
  areas: z
    .array(z.enum(AREA_KEYS))
    .min(1, "Tick at least one area.")
    .transform((a) => [...new Set(a)].sort()),
});
export type ConsoleRoleInput = z.input<typeof consoleRoleSchema>;
