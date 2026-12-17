import { z } from "zod";
import { serviceOrderSchema } from "../check-in/schemas";
import { checkLines, linesShape } from "../estimates/schemas";
import { optionalIndianMobile } from "../../lib/validation";
import { dateOnly } from "./schemas";

/**
 * How the customer for this visit relates to the vehicle (Create Job Card, step 3).
 * - same_owner: the current owner brought it and is billed.
 * - new_owner: the vehicle was sold; the picked customer becomes the owner (history kept) and is billed.
 * - brought_by: the owner stays the owner and is billed; someone else brought it in.
 */
export const PARTIES = ["same_owner", "new_owner", "brought_by"] as const;
export type Party = (typeof PARTIES)[number];

export const BROUGHT_BY_RELATIONS = ["family", "sibling", "friend", "driver", "employee", "other"] as const;
export type BroughtByRelation = (typeof BROUGHT_BY_RELATIONS)[number];
export const BROUGHT_BY_LABELS: Record<BroughtByRelation, string> = {
  family: "Family Member",
  sibling: "Brother / Sister",
  friend: "Friend",
  driver: "Driver",
  employee: "Employee",
  other: "Other",
};

const optionalUuid = z.uuid().optional().or(z.literal("").transform(() => undefined));
const optionalName = z
  .string()
  .trim()
  .max(120, "Keep the name under 120 characters.")
  .optional()
  .transform((v) => v || undefined);

/**
 * Every field is optional so callers that send none (the mobile API, older clients) get the
 * old behaviour: the vehicle's current owner is the customer and nothing else changes.
 */
export const partyShape = {
  party: z.enum(PARTIES).optional(),
  /** The owner the advisor saw when picking the vehicle; the save is refused if it changed since. */
  expectedOwnerId: optionalUuid,
  /** The customer picked in step 2. New owner: the buyer. Brought by: that person's profile. */
  partyCustomerId: optionalUuid,
  /** Brought by without a profile: typed name and mobile. With a profile they come from it. */
  broughtByName: optionalName,
  broughtByPhone: optionalIndianMobile,
  broughtByRelation: z.enum(BROUGHT_BY_RELATIONS).optional().or(z.literal("").transform(() => undefined)),
  broughtByAuthorized: z.boolean().optional(),
};

type PartyValues = { party?: Party; partyCustomerId?: string; broughtByName?: string; broughtByPhone?: string; broughtByRelation?: BroughtByRelation };

export function checkParty(v: PartyValues, ctx: z.RefinementCtx) {
  if (v.party === "new_owner" && !v.partyCustomerId) ctx.addIssue({ code: "custom", path: ["partyCustomerId"], message: "Choose the new owner." });
  if (v.party === "brought_by") {
    if (!v.broughtByRelation) ctx.addIssue({ code: "custom", path: ["broughtByRelation"], message: "Choose how they are related to the owner." });
    if (!v.partyCustomerId) {
      if (!v.broughtByName) ctx.addIssue({ code: "custom", path: ["broughtByName"], message: "Enter the name of the person who brought the vehicle." });
      if (!v.broughtByPhone) ctx.addIssue({ code: "custom", path: ["broughtByPhone"], message: "Enter their mobile number." });
    }
  }
}

/**
 * Create Job Card (one page): vehicle, customer and how they relate, then the visit (the
 * check-in fields plus engineer and expected delivery) with the services, parts and charges the
 * estimate builder uses. Lines are optional; more can be added on the Job Card afterwards.
 */
export const createServiceOrderSchema = serviceOrderSchema
  .extend({ ...linesShape, ...partyShape, expectedDate: dateOnly })
  .superRefine((v, ctx) => {
    checkLines(v, ctx, { noun: "Job Card", requireOne: false });
    checkParty(v, ctx);
  });

export type CreateServiceOrderInput = z.input<typeof createServiceOrderSchema>;
export type CreateServiceOrderValues = z.output<typeof createServiceOrderSchema>;
