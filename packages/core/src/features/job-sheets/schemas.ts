import { z } from "zod";
import { PHOTO_PHASES } from "./photos";
import { fromMilli, toMilli } from "../../lib/quantity";
import { rupeesToPaise } from "../../lib/money";
import { REOPEN_REASONS, RWR_REASONS } from "../../config/checklists";

/* Shared between the job card forms and their server actions. */

export const WO_STATUSES = ["received", "in_progress", "awaiting_parts", "paused", "awaiting_qc", "completed", "delivered", "rwr", "cancelled"] as const;
export type WoStatus = (typeof WO_STATUSES)[number];

export const JOB_SHEET_TABS = ["in_progress", "awaiting_parts", "awaiting_qc", "all"] as const;
export type JobSheetTab = (typeof JOB_SHEET_TABS)[number];
export const JOB_SHEET_TAB_LABELS: Record<JobSheetTab, string> = {
  in_progress: "In Progress",
  awaiting_parts: "Pending for Parts",
  awaiting_qc: "Awaiting QC",
  all: "All",
};

export const DATE_FILTERS = ["today", "7d", "30d"] as const;
export type DateFilter = (typeof DATE_FILTERS)[number];
export const DATE_FILTER_LABELS: Record<DateFilter, string> = { today: "Opened Today", "7d": "Last 7 Days", "30d": "Last 30 Days" };

export const TASK_STATUSES = ["pending", "in_progress", "done", "skipped"] as const;

export const GST_RATES = [0, 500, 1200, 1800, 2800] as const;

const qty = z
  .string()
  .trim()
  .refine((v) => /^\d+(\.\d{1,3})?$/.test(v) && toMilli(v) > 0, "Enter a quantity above 0 (up to 3 decimals).")
  .transform((v) => fromMilli(toMilli(v)));

const rupees = z
  .string()
  .trim()
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v.replace(/[₹,\s]/g, "")), "Enter rupees, e.g. 450 or 450.50.")
  .transform((v) => rupeesToPaise(v));

const optionalRupees = z
  .string()
  .trim()
  .optional()
  .refine((v) => !v || /^\d+(\.\d{1,2})?$/.test(v.replace(/[₹,\s]/g, "")), "Enter rupees, e.g. 100.")
  .transform((v) => (v ? rupeesToPaise(v) : 0));

const gstRate = z
  .string()
  .refine((v) => (GST_RATES as readonly number[]).includes(Number(v)), "Choose a GST rate.")
  .transform(Number);

export const addLineSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("service"),
    garageServiceId: z.uuid("Choose a service."),
    quantity: qty,
    unitPrice: rupees,
    discount: optionalRupees,
    /** Parts the service uses, ticked in the form; added at their selling price. */
    parts: z.array(z.object({ partId: z.uuid(), quantity: qty })).max(30).optional(),
  }),
  /** A part from inventory (partId), or an outside part typed by name (partId ""): billed, not taken from stock. */
  z
    .object({
      kind: z.literal("part"),
      partId: z.union([z.uuid("Choose a part from the list, or type its name."), z.literal("")]),
      description: z.string().trim().max(160).optional(),
      quantity: qty,
      unitPrice: rupees,
      discount: optionalRupees,
      /** Covered by warranty: saved at ₹0, whatever price was sent. */
      underWarranty: z.boolean().optional(),
      taxRate: z
        .string()
        .optional()
        .refine((v) => v === undefined || (GST_RATES as readonly number[]).includes(Number(v)), "Choose a GST rate.")
        .transform((v) => (v === undefined ? undefined : Number(v))),
    })
    .superRefine((v, ctx) => {
      if (v.partId) return;
      if (!v.description || v.description.length < 2) ctx.addIssue({ code: "custom", path: ["partId"], message: "Choose a part, or type its name." });
      if (v.taxRate === undefined) ctx.addIssue({ code: "custom", path: ["taxRate"], message: "Choose a GST rate." });
    }),
  // Labour is one price for the job: a charge, not a task.
  z.object({
    kind: z.literal("labour"),
    description: z.string().trim().min(2, "Describe the labour.").max(160),
    unitPrice: rupees,
    discount: optionalRupees,
    taxRate: gstRate,
  }),
  // Any other charge (towing, diagnosis, consumables): one price, no task, no stock. Same "other" kind as on estimates.
  z.object({
    kind: z.literal("other"),
    description: z.string().trim().min(2, "Describe the charge, e.g. Towing or Diagnosis.").max(160),
    unitPrice: rupees,
    discount: optionalRupees,
    taxRate: gstRate,
  }),
]);
export type AddLineInput = z.input<typeof addLineSchema>;

export const dateOnly = z
  .string()
  .trim()
  .optional()
  .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), "Pick a date.")
  .transform((v) => v || null);

export const assignSchema = z.object({
  engineerStaffId: z.string().optional().transform((v) => v || null).pipe(z.uuid().nullable()),
  bayId: z.string().optional().transform((v) => v || null).pipe(z.uuid().nullable()),
  expectedDate: dateOnly,
  expectedTime: z
    .string()
    .optional()
    .refine((v) => !v || /^\d{2}:\d{2}$/.test(v), "Pick a time.")
    .transform((v) => v || null),
});
export type AssignInput = z.input<typeof assignSchema>;

export const reasonSchema = z.object({ reason: z.string().trim().min(3, "Give a reason.").max(500) });
export type ReasonInput = z.input<typeof reasonSchema>;

/** Reopen a completed job card: one of REOPEN_REASONS; "other" needs the reason typed in. */
export const reopenSchema = z
  .object({
    reason: z.enum(Object.keys(REOPEN_REASONS) as [keyof typeof REOPEN_REASONS, ...(keyof typeof REOPEN_REASONS)[]], "Choose a reason."),
    note: z.string().trim().max(300, "Keep the reason under 300 characters.").optional(),
  })
  .refine((v) => v.reason !== "other" || (v.note?.length ?? 0) >= 3, { path: ["note"], message: "Type the reason." });
export type ReopenInput = z.input<typeof reopenSchema>;

/** The reason as written to the timeline and activity log: the label, or the typed text for "other". */
export function reopenReasonText(v: z.output<typeof reopenSchema>): string {
  return v.reason === "other" ? v.note! : REOPEN_REASONS[v.reason];
}

export const rwrSchema = z
  .object({
    reason: z.enum(Object.keys(RWR_REASONS) as [keyof typeof RWR_REASONS, ...(keyof typeof RWR_REASONS)[]], "Choose a reason."),
    note: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.reason !== "other" || !!v.note, { path: ["note"], message: "Add a note for the reason." });
export type RwrInput = z.input<typeof rwrSchema>;

export const instructionsSchema = z.object({ instructions: z.string().trim().max(4000) });

export const recommendationSchema = z.object({
  text: z.string().trim().min(3, "Describe the recommended work.").max(300),
  priority: z.enum(["low", "medium", "high"]),
  dueKm: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || /^\d{1,7}$/.test(v.replace(/,/g, "")), "Enter km as a whole number.")
    .transform((v) => (v ? Number(v.replace(/,/g, "")) : null)),
  dueDate: dateOnly,
});
export type RecommendationFormInput = z.input<typeof recommendationSchema>;

/** "2026-11-20" + "17:30" (India time) → Date. Without a time: 6 pm, the usual handover. */
export function indiaDateTime(date: string, time?: string | null): Date {
  return new Date(`${date}T${time ?? "18:00"}:00+05:30`);
}

/** Paise → the rupee string a form edits. */
export function paiseToInput(paise: number): string {
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

export const INSPECTION_RESULTS = ["ok", "attention", "issue"] as const;

/** One inspection point (the photo travels separately as a file). */
export const inspectionPointSchema = z.object({
  title: z.string().trim().min(1, "Name the part or area checked.").max(120, "Keep the name under 120 characters."),
  result: z.enum(INSPECTION_RESULTS, "Choose the condition."),
  note: z
    .string()
    .trim()
    .max(500, "Keep the note under 500 characters.")
    .transform((v) => v || null),
});

export const conditionPhotoSchema = z.object({
  phase: z.enum(PHOTO_PHASES, "Choose before or after."),
  area: z.string().trim().max(60, "Keep the area under 60 characters."),
});

export type InspectionPointInput = z.input<typeof inspectionPointSchema>;
