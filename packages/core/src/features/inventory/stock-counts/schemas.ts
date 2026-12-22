import { z } from "zod";
import { stockCountStatus } from "../../../config/status";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { optionalText } from "../../../lib/validation";

/* Stock count shapes shared by the screens and the actions. Pure: no server imports. */

export const COUNT_STATUSES = ["counting", "submitted", "approved", "cancelled"] as const;
export type CountStatus = (typeof COUNT_STATUSES)[number];
export const COUNT_KIND_LABELS = { opening: "Opening Count", full: "Every Part", partial: "Chosen Categories" } as const;

/** The badge for a count. A submitted opening count waits for CarVolf, not for an approver in the garage. */
export function countTag(c: { kind: keyof typeof COUNT_KIND_LABELS; status: CountStatus }) {
  const tag = stockCountStatus[c.status];
  if (c.kind !== "opening") return tag;
  return c.status === "submitted" ? { ...tag, label: "Ready for CarVolf" } : c.status === "approved" ? { ...tag, label: "Applied" } : tag;
}

export const startCountSchema = z.object({
  /** "all", or only the ticked categories. */
  scope: z.enum(["all", "categories"]),
  categories: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
  note: optionalText(300),
}).refine((v) => v.scope === "all" || v.categories.length > 0, { path: ["categories"], message: "Tick at least one category." });
export type StartCountInput = z.input<typeof startCountSchema>;

/** What is on the shelf, as typed; zero is a count too. */
export const countedQty = z
  .string()
  .trim()
  .refine((v) => /^\d{1,9}(\.\d{1,3})?$/.test(v), "Enter a quantity, up to 3 decimals.")
  .transform((v) => fromMilli(toMilli(v)));

export const enterCountSchema = z.object({
  partId: z.uuid(),
  counted: countedQty,
  /** What the person's screen showed as counted (null: nothing), so they aren't replacing someone else's figure unseen. */
  seen: z.string().nullable(),
});
export type EnterCountInput = z.input<typeof enterCountSchema>;

export const sendBackSchema = z.object({ reason: z.string().trim().min(3, "Say what to count again.").max(300, "Keep the reason under 300 characters.") });
export type SendBackInput = z.input<typeof sendBackSchema>;

/** While counting: every part, what is left, or what has been entered. Afterwards: what the approver looks at first. */
export const ENTRY_VIEWS = ["all", "left", "counted"] as const;
export type EntryView = (typeof ENTRY_VIEWS)[number];
export const ENTRY_VIEW_LABELS: Record<EntryView, string> = { all: "All Parts", left: "Not Counted", counted: "Counted" };
export const REVIEW_VIEWS = ["differences", "counted", "left"] as const;
export type ReviewView = (typeof REVIEW_VIEWS)[number];
export const REVIEW_VIEW_LABELS: Record<ReviewView, string> = { differences: "Differences", counted: "All Counted", left: "Not Counted" };
