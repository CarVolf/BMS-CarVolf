import { z } from "zod";
import { TAX_RATE_OPTIONS } from "../settings/settings-schemas";
import { CAR_SIZES, type CarSize } from "./car-size";

/* The garage's services (Settings → Services). Runs in the dialog and again in the action. */

const spaced = (s: string) => s.replace(/\s+/g, " ");

export const TIME_UNITS = ["min", "hr"] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

/** "90" min → 90; "1.5" hr → 90. Null when it isn't a number or doesn't come to whole minutes. */
export function toMinutes(value: string, unit: TimeUnit): number | null {
  const s = value.trim();
  if (unit === "min") return /^\d+$/.test(s) ? Number(s) : null;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const hundredths = Math.round(Number(s) * 100) * 60;
  return hundredths % 100 === 0 ? hundredths / 100 : null;
}

/** How the form shows a stored time: whole hours in hours, anything else in minutes. */
export function timeForForm(minutes: number): { minutes: string; timeUnit: TimeUnit } {
  return minutes >= 60 && minutes % 60 === 0 ? { minutes: String(minutes / 60), timeUnit: "hr" } : { minutes: String(minutes), timeUnit: "min" };
}

const categoryName = z.string().trim().max(60, "Keep the category under 60 characters.").transform(spaced);

const RUPEES = /^\d{1,7}(\.\d{1,2})?$/;
/** Rupees for one car size, or blank to charge the service's own price. */
const sizePrice = z
  .string()
  .trim()
  .refine((s) => s === "" || RUPEES.test(s.replace(/,/g, "")), "Enter an amount in rupees, e.g. 1499.")
  .optional();

/** A part from the garage's inventory that goes on the job card with the service. */
const servicePart = z.object({
  partId: z.uuid("Choose a part."),
  quantity: z
    .string()
    .trim()
    .refine((s) => /^\d{1,6}(\.\d{1,3})?$/.test(s) && Number(s) > 0, "Enter a quantity above 0, e.g. 1 or 3.5."),
});

export const garageServiceSchema = z
  .object({
    name: z.string().trim().min(1, "Enter the service name.").max(100, "Keep the service name under 100 characters.").transform(spaced),
    /** A category the garage already uses, or a new one; blank is Other Services. */
    category: categoryName.optional().transform((s) => s || null),
    sacCode: z
      .string()
      .trim()
      .optional()
      .transform((s) => s || null)
      .refine((s) => s === null || /^\d{4,8}$/.test(s), "SAC is 4 to 8 digits, e.g. 9987."),
    /** Rupees as typed, GST extra; stored in paise. */
    price: z
      .string()
      .trim()
      .min(1, "Enter the price.")
      .refine((s) => RUPEES.test(s.replace(/,/g, "")), "Enter an amount in rupees, e.g. 1499 or 1499.50."),
    /** Left out: the service keeps the size prices it has. */
    sizePrices: z.object(Object.fromEntries(CAR_SIZES.map((s) => [s, sizePrice])) as Record<CarSize, typeof sizePrice>).optional(),
    minutes: z.string().trim().min(1, "Enter the time."),
    timeUnit: z.enum(TIME_UNITS).default("min"),
    taxRate: z.coerce.number().refine((v) => (TAX_RATE_OPTIONS as readonly number[]).includes(v), "Choose a GST rate."),
    isActive: z.boolean().default(true),
    /** Left out: the service keeps the parts it has. */
    parts: z.array(servicePart).max(30, "Keep it to 30 parts.").optional(),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.parts?.forEach((p, i) => {
      if (seen.has(p.partId)) ctx.addIssue({ code: "custom", path: ["parts", i, "partId"], message: "This part is already listed." });
      seen.add(p.partId);
    });
    const total = toMinutes(v.minutes, v.timeUnit);
    if (total === null) ctx.addIssue({ code: "custom", path: ["minutes"], message: v.timeUnit === "hr" ? "Enter hours as a number, e.g. 2 or 1.5." : "Enter whole minutes, e.g. 45." });
    else if (total < 5 || total > 14_400) ctx.addIssue({ code: "custom", path: ["minutes"], message: "Enter a time between 5 minutes and 240 hours." });
  })
  .transform(({ timeUnit, ...v }) => ({ ...v, minutes: toMinutes(v.minutes, timeUnit)! }));
export type GarageServiceInput = z.input<typeof garageServiceSchema>;
export type GarageServiceValues = z.output<typeof garageServiceSchema>;

export const renameCategorySchema = z.object({
  from: z.string().min(1, "This category no longer exists.").max(200),
  to: categoryName.refine((s) => s.length > 0, "Enter the category name."),
});
export type RenameCategoryInput = z.input<typeof renameCategorySchema>;
