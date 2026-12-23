/* Insurance claim words and steps. Pure: shared by the screens and the server. */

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
