import { z } from "zod";
import { JOB_PRODUCT_KEYS } from "@bms-carvolf/config/products";
import { JOB_SOURCES, RWR_REASONS } from "../../config/checklists";

/**
 * One schema for the New Check-In sheet (client) and the check-in action (server).
 * Fuel level is no longer recorded: older app builds may still send `fuelIn`; zod drops the
 * unknown key, so it is accepted and ignored.
 */

export const SOURCE_KEYS = Object.keys(JOB_SOURCES) as [keyof typeof JOB_SOURCES, ...(keyof typeof JOB_SOURCES)[]];
export const RWR_KEYS = Object.keys(RWR_REASONS) as [keyof typeof RWR_REASONS, ...(keyof typeof RWR_REASONS)[]];

const optionalUuid = z.uuid().optional().or(z.literal("").transform(() => undefined));

export const checkInSchema = z.object({
  vehicleId: z.uuid("Find the vehicle, or add a new one."),
  odometerIn: z
    .string()
    .trim()
    .transform((v) => v.replace(/[,\s]/g, ""))
    .pipe(z.string().regex(/^\d{1,7}$/, "Enter the odometer reading in km.").transform(Number)),
  source: z.enum(SOURCE_KEYS),
  /** Asked only where the branch has two job lines; left out, the branch's first (jobs/lines.ts). */
  productKey: z.enum(JOB_PRODUCT_KEYS, "Choose a product line.").optional(),
  complaint: z.string().trim().min(1, "Enter the customer's complaint.").max(1000, "Keep the complaint under 1000 characters."),
  advisorStaffId: optionalUuid,
  /** Set only after the user confirms starting a second open job for the vehicle. */
  allowSecondOpenJob: z.boolean().optional(),
  /** The booking this vehicle arrived for: marked Checked In with the visit, in the same save. */
  appointmentId: optionalUuid,
});

export type CheckInInput = z.input<typeof checkInSchema>;

/**
 * Create Job Card (Job Cards page): the check-in fields plus the engineer. Opens the
 * visit and its Job Card in one step, for garages that don't use Check-In.
 */
export const serviceOrderSchema = checkInSchema.extend({
  /** Optional; one point per line. Blank lines are dropped. */
  complaint: z
    .string()
    .max(1000, "Keep the work requested under 1000 characters.")
    .optional()
    .transform((v) =>
      (v ?? "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .join("\n"),
    ),
  engineerStaffId: optionalUuid,
});

export type ServiceOrderInput = z.input<typeof serviceOrderSchema>;

export const rwrSchema = z
  .object({
    reason: z.enum(RWR_KEYS, "Choose a reason."),
    note: z
      .string()
      .trim()
      .max(500, "Keep the note under 500 characters.")
      .optional()
      .transform((v) => v || undefined),
  })
  .refine((v) => v.reason !== "other" || !!v.note, { path: ["note"], message: "Add a note for the reason." });

export type RwrInput = z.input<typeof rwrSchema>;

/** A vehicle as the check-in search shows it: registration, model, owner and any open job. */
export type CheckInVehicleOption = {
  id: string;
  registrationNo: string;
  make: string;
  model: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  /** The master model behind the vehicle's variant; null for a make and model typed by hand. Filters parts by fitment. */
  modelId?: string | null;
  /** The last km saved for this vehicle (its record or its latest check-in), to prefill the odometer. */
  lastOdometerKm: number | null;
  openJob: { id: string; jobNumber: string } | null;
};

export const CHECK_IN_TABS = [
  { key: "all", label: "All" },
  { key: "checked_in", label: "Checked In" },
  { key: "inspection", label: "Inspection" },
  { key: "estimate", label: "Estimate" },
  { key: "rwr", label: "RWR" },
] as const;
export type CheckInTab = (typeof CHECK_IN_TABS)[number]["key"];
