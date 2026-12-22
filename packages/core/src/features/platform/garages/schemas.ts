import { z } from "zod";
import {
  indianMobile,
  indianPhone,
  optionalEmail,
  optionalGstin,
  optionalIndianMobile,
  optionalIndianPhone,
  optionalPan,
  optionalPincode,
  optionalText,
  requiredText,
} from "../../../lib/validation";
import { GARAGE_CODE_PATTERN } from "../../../lib/numbering";
import { DEFAULT_PRODUCTS, isProductKey, RELEASED_PRODUCTS } from "@bms-carvolf/config/products";
import { ROLE_TEMPLATES } from "@bms-carvolf/config/role-templates";
import { productKeySchema } from "../products/schemas";

import { BILLING_CYCLES } from "../../subscription/rules";
import { optionalWebsite } from "../../settings/settings-schemas";

/** Shared by the onboarding wizard (client, per step) and the console actions (server). */

export const GARAGE_TYPES = ["independent", "franchise", "authorised_service_centre", "multi_brand", "detailing_studio"] as const;
export type GarageType = (typeof GARAGE_TYPES)[number];
export const GARAGE_TYPE_LABELS: Record<GarageType, string> = {
  independent: "Independent",
  franchise: "Franchise",
  authorised_service_centre: "Authorised Service Centre",
  multi_brand: "Multi-Brand",
  detailing_studio: "Detailing Studio",
};

export const GARAGE_STATUSES = ["pending", "trial", "active", "inactive", "suspended"] as const;
export type GarageStatus = (typeof GARAGE_STATUSES)[number];

export const ROLE_KEYS = ROLE_TEMPLATES.map((r) => r.key) as [string, ...string[]];
export const ROLE_OPTIONS = ROLE_TEMPLATES.map((r) => ({ value: r.key, label: r.name }));

const optionalUuid = z.uuid().optional().or(z.literal("").transform(() => undefined));

export const basicInfoSchema = z.object({
  name: requiredText("the garage name", 120),
  /** Empty = CVG + next number. */
  code: z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(z.string().regex(GARAGE_CODE_PATTERN, "Use 3–16 capital letters, digits or hyphens.").optional()),
  type: z.enum(GARAGE_TYPES),
  gstin: optionalGstin,
  email: z.string().trim().toLowerCase().pipe(z.email("Enter the garage's email.")),
  phone: indianPhone,
  addressLine1: requiredText("the street address", 200),
  addressLine2: optionalText(200),
  stateId: z.uuid("Choose a state."),
  cityId: optionalUuid,
  pincode: optionalPincode,
});

const ownerSchema = z.object({
  name: requiredText("the owner's name", 120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter the owner's email. It becomes their sign-in ID.")),
  phone: indianMobile,
});

export const memberSchema = z.object({
  name: requiredText("their name", 120),
  email: optionalEmail,
  phone: optionalIndianMobile,
  roleKey: z.enum(ROLE_KEYS, "Choose a role."),
});

export const teamSchema = z
  .object({ owner: ownerSchema, members: z.array(memberSchema).max(20, "Add up to 20 people here; add the rest from Staff later.") })
  .superRefine((v, ctx) => {
    const seen = new Set([v.owner.email]);
    v.members.forEach((m, i) => {
      if (!m.email) return;
      if (seen.has(m.email)) ctx.addIssue({ code: "custom", path: ["members", i, "email"], message: "This email is already used above." });
      seen.add(m.email);
    });
  });

export const planStepSchema = z.object({
  planId: z.uuid("Choose a plan."),
  cycle: z.enum(BILLING_CYCLES),
  startTrial: z.boolean(),
  /** Unused since every service of a ticked category is copied; kept so older clients still validate. */
  serviceIds: z.array(z.uuid()).max(2000).default([]),
  /** Service categories ticked in the wizard. Absent means every category the plan offers. */
  categoryIds: z.array(z.uuid()).max(500).optional(),
  /** Product lines the garage starts with. Absent means the defaults; who may change them is checked on the server. */
  products: z.array(productKeySchema).min(1, "Choose at least one product line.").default([...DEFAULT_PRODUCTS]),
});

export const preferencesSchema = z.object({
  requiresApproval: z.boolean(),
});

export const provisionSchema = z.object({
  basic: basicInfoSchema,
  team: teamSchema,
  plan: planStepSchema,
  preferences: preferencesSchema,
});
export type ProvisionInput = z.input<typeof provisionSchema>;
export type ProvisionValues = z.output<typeof provisionSchema>;

export const WIZARD_STEPS = [
  { key: "basic", label: "Basic Info" },
  { key: "team", label: "Owner & Team" },
  { key: "plan", label: "Plan & Cycle" },
  { key: "preferences", label: "Preferences" },
  { key: "review", label: "Review & Create" },
] as const;

export const garageStatusSchema = z
  .object({
    status: z.enum(["active", "inactive", "suspended"]),
    reason: optionalText(500),
  })
  .refine((v) => v.status === "active" || !!v.reason, { path: ["reason"], message: "Enter a reason. The garage team sees it in the activity log." });
export type GarageStatusInput = z.input<typeof garageStatusSchema>;

export const changePlanSchema = z.object({
  planId: z.uuid("Choose a plan."),
  cycle: z.enum(BILLING_CYCLES),
  note: optionalText(500),
});
export type ChangePlanInput = z.input<typeof changePlanSchema>;

export const TRIAL_EXTENSIONS = ["7", "14", "30"] as const;
export const extendTrialSchema = z.object({ days: z.enum(TRIAL_EXTENSIONS, "Choose how many days.").transform(Number) });
export type ExtendTrialInput = z.input<typeof extendTrialSchema>;

export const cancelSubscriptionSchema = z.object({ reason: requiredText("a reason", 500) });
export type CancelSubscriptionInput = z.input<typeof cancelSubscriptionSchema>;

/**
 * Edit Details from the console: the garage's profile plus its primary branch address.
 * The garage code is not editable: it prefixes every Job ID already issued.
 */
export const garageDetailsSchema = z.object({
  name: requiredText("the garage name", 120),
  legalName: optionalText(160),
  type: z.enum(GARAGE_TYPES),
  gstin: optionalGstin,
  pan: optionalPan,
  phone: indianPhone,
  email: optionalEmail,
  website: optionalWebsite,
  addressLine1: requiredText("the street address", 200),
  addressLine2: optionalText(200),
  stateId: z.uuid("Choose a state."),
  cityId: optionalUuid,
  pincode: optionalPincode,
});
export type GarageDetailsInput = z.input<typeof garageDetailsSchema>;
export type GarageDetailsValues = z.output<typeof garageDetailsSchema>;

/** Archive, Restore and Erase all ask for the garage code, typed, as the confirmation. */
const confirmCode = z.string().trim().toUpperCase().min(1, "Type the garage code to confirm.");
export const archiveGarageSchema = z.object({ confirmCode, reason: requiredText("a reason", 500) });
export type ArchiveGarageInput = z.input<typeof archiveGarageSchema>;
export const restoreGarageSchema = z.object({ confirmCode });
export type RestoreGarageInput = z.input<typeof restoreGarageSchema>;
export const eraseGarageSchema = z.object({ confirmCode });
export type EraseGarageInput = z.input<typeof eraseGarageSchema>;

export const ARCHIVED_FILTER = "archived";

/** List filters from the URL. */
export function parseGarageFilters(sp: Record<string, string | string[] | undefined> | URLSearchParams) {
  const get = (k: string) => (sp instanceof URLSearchParams ? sp.get(k) : typeof sp[k] === "string" ? (sp[k] as string) : null) ?? undefined;
  const status = get("status");
  const line = get("line");
  const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
  return {
    q: get("q")?.trim() || undefined,
    status: GARAGE_STATUSES.includes(status as GarageStatus) ? (status as GarageStatus) : undefined,
    /** status=archived lists archived garages instead of live ones. */
    archived: status === ARCHIVED_FILTER,
    planId: uuid(get("plan")),
    cityId: uuid(get("city")),
    product: line && isProductKey(line) && RELEASED_PRODUCTS.includes(line) ? line : undefined,
  };
}
export type GarageFilters = ReturnType<typeof parseGarageFilters>;

/** Console Team tab: one member's details, including the sign-in email when they have a login. */
export const garageMemberSchema = z.object({
  name: requiredText("the full name", 120),
  phone: indianMobile,
  email: optionalEmail,
  roleId: z.uuid("Choose a role."),
  status: z.enum(["active", "disabled"]),
});
export type GarageMemberInput = z.input<typeof garageMemberSchema>;
export type GarageMemberValues = z.output<typeof garageMemberSchema>;

/** Console Overview → Branches: one branch's contact details and address. */
export const garageBranchSchema = z.object({
  name: requiredText("the branch name", 120),
  phone: optionalIndianPhone,
  email: optionalEmail,
  gstin: optionalGstin,
  addressLine1: requiredText("the street address", 200),
  addressLine2: optionalText(200),
  stateId: z.uuid("Choose a state."),
  cityId: optionalUuid,
  pincode: optionalPincode,
});
export type GarageBranchInput = z.input<typeof garageBranchSchema>;
export type GarageBranchValues = z.output<typeof garageBranchSchema>;

/** Services tab: the service categories the garage offers (the rest stay out of its catalogue). */
export const garageServiceCategoriesSchema = z.object({
  categoryIds: z.array(z.uuid()).min(1, "Tick at least one service category.").max(500),
});
export type GarageServiceCategoriesInput = z.input<typeof garageServiceCategoriesSchema>;
