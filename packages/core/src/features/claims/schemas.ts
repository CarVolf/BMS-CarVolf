import { z } from "zod";
import { optionalDate, optionalIndianPhone, optionalText, requiredText } from "../../lib/validation";
import { checkInSchema } from "../check-in/schemas";
import { checkParty, partyShape } from "../job-sheets/create-schema";
import { parseRupees } from "../payments/schemas";

/* Insurance claim words, steps and forms. Pure: shared by the screens and the server. */

export const CLAIM_KINDS = { cashless: "Cashless", reimbursement: "Reimbursement" } as const;
export type ClaimKind = keyof typeof CLAIM_KINDS;

export const CLAIM_STATUSES = {
  intimated: { label: "Intimated", tone: "neutral" },
  survey_pending: { label: "Survey Pending", tone: "warning" },
  estimate_sent: { label: "Estimate Sent", tone: "info" },
  approved: { label: "Approved", tone: "success" },
  partly_approved: { label: "Partly Approved", tone: "success" },
  rejected: { label: "Rejected", tone: "error" },
  re_inspection: { label: "Re-Inspection", tone: "warning" },
} as const;
export type ClaimStatus = keyof typeof CLAIM_STATUSES;

/** Before the insurer decides. These are set by hand, in either direction; a decision comes with its amounts. */
export const OPEN_CLAIM_STEPS = ["intimated", "survey_pending", "estimate_sent"] as const satisfies readonly ClaimStatus[];
export type OpenClaimStep = (typeof OPEN_CLAIM_STEPS)[number];
export const isOpenClaim = (s: ClaimStatus): s is OpenClaimStep => (OPEN_CLAIM_STEPS as readonly string[]).includes(s);
export const isClaimStatus = (v: string | undefined): v is ClaimStatus => !!v && v in CLAIM_STATUSES;
export const isClaimKind = (v: string | undefined): v is ClaimKind => !!v && v in CLAIM_KINDS;

// ---------- Forms ----------

const optionalId = z.uuid().optional().or(z.literal("").transform(() => undefined));

const indiaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

/** What the insurer is told: the same on New Claim, on a claim added to a job, and when editing one. */
const detailsShape = {
  insurerId: z.uuid("Choose the insurer."),
  tpaId: optionalId,
  kind: z.enum(Object.keys(CLAIM_KINDS) as [ClaimKind, ...ClaimKind[]], "Choose the claim type."),
  policyNo: requiredText("the policy number", 60),
  insurerClaimNo: optionalText(60),
  accidentOn: z.iso.date("Choose the accident date.").refine((d) => d <= indiaToday(), "The accident date can't be in the future."),
  excess: z
    .string()
    .trim()
    .transform((v, ctx) => {
      const paise = parseRupees(v);
      if (paise === undefined) ctx.addIssue({ code: "custom", message: "Enter the excess in rupees, or 0." });
      return paise ?? 0;
    }),
};

export const claimDetailsSchema = z.object(detailsShape);
export type ClaimDetailsInput = z.input<typeof claimDetailsSchema>;

/** A new claim before anything is typed. Here, not beside the fields, because a server page starts from it too. */
export const BLANK_CLAIM: ClaimDetailsInput = { insurerId: "", tpaId: "", kind: "cashless", policyNo: "", insurerClaimNo: "", accidentOn: "", excess: "0" };

export const claimSurveySchema = z.object({
  surveyorName: optionalText(120),
  surveyorPhone: optionalIndianPhone,
  surveyOn: optionalDate,
  surveyNotes: optionalText(2000),
});
export type ClaimSurveyInput = z.input<typeof claimSurveySchema>;

/** New Claim: the visit as on Create Job Card, and the claim. The line is always Body Shop, so it isn't asked. */
export const newClaimSchema = checkInSchema
  .omit({ productKey: true })
  .extend({ ...partyShape, ...detailsShape })
  .superRefine((v, ctx) => checkParty(v, ctx));
export type NewClaimFormInput = z.input<typeof newClaimSchema>;

export const claimReasonSchema = requiredText("why the claim is removed", 300);
