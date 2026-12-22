import { z } from "zod";

/*
 * Shapes of the garage's JSON settings and shared form schemas. Pure (no server imports) so
 * forms and later phases can both read them. Stored JSON is parsed with the `parse*` helpers,
 * which fall back to defaults for missing or malformed values instead of throwing.
 */

// ---------- Business hours (garage.profile.hours and branch.details.hours) ----------

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];
export const DAY_LABELS: Record<Day, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = z.string().regex(TIME, "Use 24-hour time, e.g. 09:00.");

export const dayHoursSchema = z
  .object({ open: z.boolean(), from: time, to: time })
  .refine((d) => !d.open || d.from < d.to, { path: ["to"], message: "Closing time must be after opening time." });
export type DayHours = z.output<typeof dayHoursSchema>;

export const hoursSchema = z.object(Object.fromEntries(DAYS.map((d) => [d, dayHoursSchema])) as Record<Day, typeof dayHoursSchema>);
export type BusinessHours = z.output<typeof hoursSchema>;

export const DEFAULT_HOURS: BusinessHours = Object.fromEntries(
  DAYS.map((d) => [d, { open: d !== "sun", from: "09:00", to: "19:00" }]),
) as BusinessHours;

export function parseHours(value: unknown): BusinessHours {
  const src = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return Object.fromEntries(
    DAYS.map((d) => {
      const r = dayHoursSchema.safeParse(src[d]);
      return [d, r.success ? r.data : DEFAULT_HOURS[d]];
    }),
  ) as BusinessHours;
}

// ---------- Documents setting ----------

export const documentSettingsSchema = z.object({
  estimateValidityDays: z.coerce
    .number({ error: "Enter the number of days." })
    .int("Use whole days.")
    .min(1, "At least 1 day.")
    .max(90, "At most 90 days."),
  invoiceTerms: z.string().trim().max(2000, "Keep invoice terms under 2,000 characters."),
  estimateTerms: z.string().trim().max(2000, "Keep estimate terms under 2,000 characters."),
  footerLine: z.string().trim().max(160, "Keep the footer line under 160 characters."),
  gatePassOtpMinutes: z.coerce
    .number({ error: "Enter the number of minutes." })
    .int("Use whole minutes.")
    .min(5, "At least 5 minutes.")
    .max(240, "At most 240 minutes."),
});
export type DocumentSettingsInput = z.input<typeof documentSettingsSchema>;
export type DocumentSettings = z.output<typeof documentSettingsSchema>;

export const DEFAULT_DOCUMENT_SETTINGS: DocumentSettings = {
  estimateValidityDays: 15,
  invoiceTerms: "",
  estimateTerms: "",
  footerLine: "",
  gatePassOtpMinutes: 30,
};

/** Field-by-field merge with defaults, so one bad value never discards the rest. */
function mergeFields<T extends Record<string, unknown>>(schema: z.ZodObject, defaults: T, value: unknown): T {
  const src = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...defaults };
  for (const [key, field] of Object.entries(schema.shape)) {
    if (!(key in src)) continue;
    const r = (field as z.ZodType).safeParse(src[key]);
    if (r.success) out[key] = r.data;
  }
  return out as T;
}

export function parseDocumentSettings(value: unknown): DocumentSettings {
  return mergeFields(documentSettingsSchema, DEFAULT_DOCUMENT_SETTINGS, value);
}

// ---------- Workflow setting (optional service steps) ----------

/** Keys match WORKFLOW_MODULES in src/lib/access.ts. Missing or bad values read as off. */
export const workflowSettingsSchema = z.object({ check_in: z.boolean(), inspections: z.boolean(), qc: z.boolean() });
export type WorkflowSettings = z.output<typeof workflowSettingsSchema>;
export const DEFAULT_WORKFLOW_SETTINGS: WorkflowSettings = { check_in: false, inspections: false, qc: false };

export function parseWorkflowSettings(value: unknown): WorkflowSettings {
  return mergeFields(workflowSettingsSchema, DEFAULT_WORKFLOW_SETTINGS, value);
}

// ---------- Inventory setting ----------

/**
 * trackQuantity off (the default): staff see only whether a part is in stock, never how many.
 * On: on-hand, reserved and available quantities show across Inventory, Job Cards and reports.
 * The stock ledger runs either way; this only changes what is shown.
 */
export const inventorySettingsSchema = z.object({ trackQuantity: z.boolean() });
export type InventorySettings = z.output<typeof inventorySettingsSchema>;
export const DEFAULT_INVENTORY_SETTINGS: InventorySettings = { trackQuantity: false };

export function parseInventorySettings(value: unknown): InventorySettings {
  return mergeFields(inventorySettingsSchema, DEFAULT_INVENTORY_SETTINGS, value);
}

// ---------- Alerts setting ----------

export const ALERT_EVENTS = [
  "vehicle_checked_in",
  "estimate_sent",
  "sent_to_qc",
  "vehicle_ready",
  "invoice_raised",
  "payment_received",
  "payment_due",
  "low_stock",
  "stock_updated",
  "estimate_decided",
  "vehicle_delivered",
  "rating_received",
  "daily_summary",
] as const;
export type AlertEvent = (typeof ALERT_EVENTS)[number];
/** Events of the job flow: a garage without job cards never raises them, so its settings leave them out. */
export const JOB_ALERT_EVENTS: readonly AlertEvent[] = [
  "vehicle_checked_in", "estimate_sent", "sent_to_qc", "vehicle_ready", "estimate_decided", "vehicle_delivered", "rating_received",
];
export const ALERT_EVENT_LABELS: Record<AlertEvent, string> = {
  vehicle_checked_in: "Vehicle Checked In",
  estimate_sent: "Estimate Sent",
  sent_to_qc: "Sent to QC",
  vehicle_ready: "Vehicle Ready",
  invoice_raised: "Invoice Raised",
  payment_received: "Payment Received",
  payment_due: "Payment Due",
  low_stock: "Low Stock",
  stock_updated: "Stock Updated",
  estimate_decided: "Estimate Approved or Rejected",
  vehicle_delivered: "Vehicle Delivered",
  rating_received: "Rating Received",
  daily_summary: "Daily Summary",
};

export const ALERT_CHANNELS = ["email", "whatsapp", "sms", "push"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];
export const ALERT_CHANNEL_LABELS: Record<AlertChannel, string> = { email: "Email", whatsapp: "WhatsApp", sms: "SMS", push: "Push" };

const channelsSchema = z.object({ email: z.boolean(), whatsapp: z.boolean(), sms: z.boolean(), push: z.boolean() });
export type AlertChannels = z.output<typeof channelsSchema>;

export const alertSettingsSchema = z.object({
  events: z.object(Object.fromEntries(ALERT_EVENTS.map((e) => [e, channelsSchema])) as Record<AlertEvent, typeof channelsSchema>),
  quietHours: z.object({ enabled: z.boolean(), from: time, to: time }),
});
export type AlertSettings = z.output<typeof alertSettingsSchema>;

const DEFAULT_CHANNELS: Record<AlertEvent, AlertChannels> = {
  vehicle_checked_in: { email: true, whatsapp: true, sms: false, push: true },
  estimate_sent: { email: true, whatsapp: true, sms: false, push: true },
  sent_to_qc: { email: false, whatsapp: false, sms: false, push: true },
  vehicle_ready: { email: true, whatsapp: true, sms: false, push: true },
  invoice_raised: { email: true, whatsapp: true, sms: false, push: false },
  payment_received: { email: true, whatsapp: true, sms: false, push: false },
  payment_due: { email: true, whatsapp: true, sms: false, push: false },
  low_stock: { email: true, whatsapp: false, sms: false, push: true },
  // In-app only by default: these happen often, and nothing sends them by email yet.
  stock_updated: { email: false, whatsapp: false, sms: false, push: true },
  estimate_decided: { email: false, whatsapp: false, sms: false, push: true },
  vehicle_delivered: { email: false, whatsapp: false, sms: false, push: true },
  rating_received: { email: false, whatsapp: false, sms: false, push: true },
  daily_summary: { email: true, whatsapp: false, sms: false, push: false },
};

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  events: DEFAULT_CHANNELS,
  quietHours: { enabled: false, from: "22:00", to: "07:00" },
};

export function parseAlertSettings(value: unknown): AlertSettings {
  const src = (value && typeof value === "object" ? value : {}) as { events?: Record<string, unknown>; quietHours?: unknown };
  const events = Object.fromEntries(
    ALERT_EVENTS.map((e) => {
      const r = channelsSchema.safeParse(src.events?.[e]);
      return [e, r.success ? r.data : DEFAULT_CHANNELS[e]];
    }),
  ) as AlertSettings["events"];
  const quiet = alertSettingsSchema.shape.quietHours.safeParse(src.quietHours);
  return { events, quietHours: quiet.success ? quiet.data : DEFAULT_ALERT_SETTINGS.quietHours };
}

// ---------- Company (garage columns) ----------

const optionalWebsite = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? (/^https?:\/\//i.test(v) ? v : `https://${v}`) : undefined))
  .pipe(z.url("Enter a valid website, e.g. www.example.in").max(200).optional());
export { optionalWebsite };


// ---------- Tax rates ----------

/** GST slabs offered in the rate select, in basis points. */
export const TAX_RATE_OPTIONS = [0, 500, 1200, 1800, 2800] as const;

export const taxRateSchema = z.object({
  category: z.string().trim().min(1, "Enter a category, e.g. Spare Parts.").max(80, "Keep the category under 80 characters."),
  hsnSac: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(z.string().regex(/^\d{4,8}$/, "HSN/SAC is 4 to 8 digits.").optional()),
  rate: z.coerce.number().refine((v) => (TAX_RATE_OPTIONS as readonly number[]).includes(v), "Choose a GST rate."),
  isDefault: z.boolean(),
});
export type TaxRateInput = z.input<typeof taxRateSchema>;

export function formatRateBp(bp: number): string {
  return `${bp / 100}%`;
}

// ---------- Name lists (Console Settings → Payment Methods) ----------
// Neither garages nor console admins keep a department list now: roles carry that.

export const DEFAULT_DEPARTMENTS = ["Mechanical", "Electrical", "Body Shop", "Paint", "Detailing", "Front Office", "Accounts"];

/** Stored list → clean names, no repeats (case-insensitive), defaults when never set. */
export function parseDepartments(value: unknown): string[] {
  if (!Array.isArray(value)) return DEFAULT_DEPARTMENTS;
  const seen = new Set<string>();
  return value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim())
    .filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()));
}
