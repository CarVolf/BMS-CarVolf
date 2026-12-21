import { can, type Access } from "@bms-carvolf/authorization/access";

/*
 * Header search (screens.md §1): one box finds a vehicle by registration number, a customer by
 * mobile, a job by Job ID and an invoice by number. Pure and client-safe; the queries are in
 * queries.ts.
 */

export type SearchKind = "vehicle" | "customer" | "job" | "invoice";

export type SearchHit = {
  kind: SearchKind;
  id: string;
  /** The code people type: registration, Job ID, invoice number, or the customer's name. */
  title: string;
  /** One line of context: owner and vehicle, mobile, status. */
  detail: string;
  href: string;
};

export type SearchResults = {
  vehicles: SearchHit[];
  customers: SearchHit[];
  jobs: SearchHit[];
  invoices: SearchHit[];
};

export const EMPTY_RESULTS: SearchResults = { vehicles: [], customers: [], jobs: [], invoices: [] };

/** Results per group. */
export const SEARCH_LIMIT = 5;

/** Longest query kept; anything longer is cut before it reaches the database. */
export const SEARCH_MAX_LENGTH = 64;

export type ParsedQuery = {
  /**
   * Letters and digits only, upper-cased: "mh 12-ab" → "MH12AB". Registrations, Job IDs
   * (CVG001_0142) and invoice numbers (INV-2026-0418) are compared in this form, so spaces,
   * hyphens and underscores never matter, and the value can go into a LIKE pattern as is.
   */
  key: string;
  /** The digits of a query with no letters and at least 4 digits: a mobile number, else null. */
  phone: string | null;
};

/** Below this many letters and digits the box shows its hint instead of searching. */
export const MIN_KEY_LENGTH = 2;

export function parseQuery(raw: string): ParsedQuery | null {
  const text = raw.slice(0, SEARCH_MAX_LENGTH);
  const key = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (key.length < MIN_KEY_LENGTH) return null;
  // Same rule as the Customers search: a mobile is matched only when the query has no letters.
  // "+91 98290 12345" and "098290…" keep their country and trunk prefixes out of the match.
  let phone: string | null = null;
  if (!/[a-z]/i.test(text)) {
    const digits = key.replace(/^(91|0)(?=\d{10}$)/, "");
    if (digits.length >= 4) phone = digits;
  }
  return { key, phone };
}

/** Modules whose pages can open a job; a person with none of them gets no job results. */
export const JOB_MODULES = ["check_in", "job_sheets", "qc", "delivery", "completed"] as const;

type JobRef = { id: string; stage: string; workOrderId: string | null };

/**
 * The page a job opens on, for its stage, among the pages this person may view: the job card
 * while it is in service, QC while it is checked, Ready to Deliver once QC passes, Completed Jobs
 * after delivery, and the Check-In panel before a job card exists. When the stage's own page is
 * not open to them, the next page that shows the job is used; null when none is.
 */
export function jobHref(access: Access, job: JobRef): string | null {
  const wo = job.workOrderId;
  const jobSheet = wo ? (["job_sheets", `/job-sheets/${wo}`] as const) : null;
  const checkIn = ["check_in", `/check-in?job=${job.id}`] as const;
  const byStage: Record<string, (readonly [(typeof JOB_MODULES)[number], string] | null)[]> = {
    quality_check: [wo ? ["qc", `/qc/${wo}`] : null, jobSheet],
    ready_for_delivery: [["delivery", `/delivery/${job.id}`], jobSheet],
    delivered: [["completed", `/completed/${job.id}`], jobSheet],
  };
  const candidates = byStage[job.stage] ?? [jobSheet, checkIn];
  for (const c of candidates) if (c && can(access, c[0], "view")) return c[1];
  return null;
}
