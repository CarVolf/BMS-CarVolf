import { z } from "zod";
import { isProductKey } from "@bms-carvolf/config/products";
import type { LocationOptions } from "../master/locations";
import { optionalEmail, optionalGstin, optionalIndianPhone, optionalPincode, optionalText, requiredText } from "../../lib/validation";
import { DEFAULT_HOURS, hoursSchema, parseHours, type BusinessHours } from "../settings/settings-schemas";

export const BAY_TYPES = ["flat", "hydraulic_lift", "detailing", "ev"] as const;
export type BayType = (typeof BAY_TYPES)[number];
export const BAY_TYPE_LABELS: Record<BayType, string> = { flat: "Flat", hydraulic_lift: "Hydraulic Lift", detailing: "Detailing", ev: "EV" };

export const BRANCH_TYPES = ["Workshop", "Body Shop", "Detailing Studio", "Service Point"] as const;


const uuidOrEmpty = z.uuid().optional().or(z.literal("").transform(() => undefined));

// ---------- Bank details ----------

export const bankSchema = z.object({
  holder: optionalText(120),
  bankName: optionalText(120),
  accountNumber: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v.replace(/\s/g, "") : undefined))
    .pipe(z.string().regex(/^\d{9,18}$/, "Account number is 9 to 18 digits.").optional()),
  ifsc: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v.toUpperCase() : undefined))
    .pipe(z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "Enter an 11-character IFSC, e.g. HDFC0001234.").optional()),
});
export type BankDetails = z.output<typeof bankSchema>;

/** "50100123451234" → "•••• 1234". Shown everywhere except inside the edit form. */
export function maskAccountNumber(accountNumber: string | null | undefined): string {
  if (!accountNumber) return "";
  const digits = accountNumber.replace(/\s/g, "");
  return digits.length <= 4 ? "••••" : `•••• ${digits.slice(-4)}`;
}

/** Bank details safe for the activity log: account number masked. */
export function maskBank(bank: BankDetails | undefined | null): BankDetails | null {
  if (!bank) return null;
  return { ...bank, accountNumber: bank.accountNumber ? maskAccountNumber(bank.accountNumber) : undefined };
}

// ---------- branch.details JSON ----------

/** A facility name from CarVolf's Facility Master (Master DB). */
export type Facility = string;
/** A payment method name from Console Settings → Payment Methods. */
export type PaymentMethod = string;

export type BranchDetails = {
  bank: BankDetails;
  hours: BusinessHours;
  facilities: Facility[];
  paymentMethods: PaymentMethod[];
};

export function parseBranchDetails(value: unknown): BranchDetails {
  const src = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const bankSrc = (src.bank && typeof src.bank === "object" ? src.bank : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  return {
    bank: { holder: str(bankSrc.holder), bankName: str(bankSrc.bankName), accountNumber: str(bankSrc.accountNumber), ifsc: str(bankSrc.ifsc) },
    hours: src.hours ? parseHours(src.hours) : DEFAULT_HOURS,
    facilities: Array.isArray(src.facilities) ? src.facilities.filter((f): f is string => typeof f === "string" && f.trim() !== "") : [],
    paymentMethods: Array.isArray(src.paymentMethods) ? src.paymentMethods.filter((m): m is string => typeof m === "string" && m.trim() !== "") : [],
  };
}

// ---------- Forms ----------

/** Overview tab. GSTIN (and the primary branch's registered address) go to CarVolf approval. */
export const branchSchema = z.object({
  name: requiredText("the branch name", 120),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{2,12}$/, "Use 2 to 12 of A–Z, 0–9 and -."),
  type: optionalText(60),
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  stateId: uuidOrEmpty,
  cityId: uuidOrEmpty,
  pincode: optionalPincode,
  phone: optionalIndianPhone,
  email: optionalEmail,
  upiId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v.toLowerCase() : undefined))
    .pipe(z.string().regex(/^[a-z0-9._-]{2,256}@[a-z][a-z0-9.-]{1,63}$/, "Enter a UPI ID like garage@okhdfcbank.").optional()),
  gstin: optionalGstin,
  bank: bankSchema,
});
export type BranchInput = z.input<typeof branchSchema>;
export type BranchValues = z.output<typeof branchSchema>;

/** Add Branch (multi-branch plans): the essentials; the rest is filled on the branch page. */
export const newBranchSchema = branchSchema.pick({ name: true, code: true, type: true, phone: true, email: true, stateId: true, cityId: true });
export type NewBranchInput = z.input<typeof newBranchSchema>;

export const baySchema = z.object({
  name: requiredText("the bay name", 40),
  type: z.enum(BAY_TYPES),
  isActive: z.boolean(),
  sortOrder: z.coerce.number({ error: "Enter a number." }).int("Use a whole number.").min(0, "0 or more.").max(999, "999 or less."),
});
export type BayInput = z.input<typeof baySchema>;

export const hoursFormSchema = z.object({ hours: hoursSchema });
export type HoursInput = z.input<typeof hoursFormSchema>;

export const facilitiesSchema = z.object({
  // Checked against Facility Master by the action.
  facilities: z.array(z.string().trim().min(1).max(60)).max(50),
  // Checked against Console Settings → Payment Methods by the action.
  paymentMethods: z.array(z.string().trim().min(1).max(60)).max(30),
});
export type FacilitiesInput = z.input<typeof facilitiesSchema>;

/** The registered address as one comparable value for change requests. */
export function addressValue(v: { addressLine1?: string | null; addressLine2?: string | null; stateId?: string | null; cityId?: string | null; pincode?: string | null }) {
  return {
    addressLine1: v.addressLine1 ?? null,
    addressLine2: v.addressLine2 ?? null,
    stateId: v.stateId ?? null,
    cityId: v.cityId ?? null,
    pincode: v.pincode ?? null,
  };
}
export type AddressValue = ReturnType<typeof addressValue>;

/** "Plot 14, Tonk Road, Jaipur, Rajasthan 302018" from ids, using the location master. */
export function formatAddress(v: Partial<AddressValue> | null | undefined, locations: LocationOptions): string {
  if (!v) return "";
  const cityName = locations.cities.find((c) => c.id === v.cityId)?.name;
  const stateName = locations.states.find((s) => s.id === v.stateId)?.name;
  const tail = [stateName, v.pincode].filter(Boolean).join(" ");
  return [v.addressLine1, v.addressLine2, cityName, tail].filter(Boolean).join(", ");
}

/** Product Lines tab: the garage's lines this branch uses. All of them is stored as no choice. */
export const branchLinesSchema = z.object({ products: z.array(z.string().refine(isProductKey, "Unknown product line.")).min(1, "Choose at least one product line.") });
export type BranchLinesInput = z.input<typeof branchLinesSchema>;
