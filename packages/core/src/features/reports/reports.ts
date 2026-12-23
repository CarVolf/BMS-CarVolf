import { can, type Access } from "@bms-carvolf/authorization/access";
import type { ModuleKey } from "@bms-carvolf/config/modules";
import { DEFAULT_PERIOD, type OverviewFilters, type OverviewPeriod } from "../overview/periods";

/*
 * The Reports module (PR-143). Client-safe: report keys, labels and who may open each one.
 * Opening needs Reports · View, downloading (CSV or print) Reports · Export (PERM-127). Each
 * report also needs View on the module whose records it adds up, so Reports never shows money
 * or stock a person can't already see on that module's own screen.
 */

export const REPORT_KEYS = ["sales", "collections", "gst", "stock", "slow-moving", "turnaround"] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export type ReportDef = {
  key: ReportKey;
  label: string;
  /** The module whose View right the report also needs. */
  source: ModuleKey;
  /** Stock is a snapshot of today, so it has no period. */
  periodic: boolean;
  /** Needs counted stock (Track Inventory): garages that don't count it never see quantities. */
  countedStock?: boolean;
};

export const REPORTS: readonly ReportDef[] = [
  { key: "sales", label: "Sales", source: "invoices", periodic: true },
  { key: "collections", label: "Collections", source: "payments", periodic: true },
  { key: "gst", label: "GST Summary", source: "invoices", periodic: true },
  { key: "stock", label: "Stock Valuation", source: "inventory", periodic: false, countedStock: true },
  { key: "slow-moving", label: "Slow-Moving Parts", source: "inventory", periodic: false, countedStock: true },
  { key: "turnaround", label: "Job Turnaround", source: "job_sheets", periodic: true },
];

export const isReportKey = (v: string | undefined): v is ReportKey => (REPORT_KEYS as readonly string[]).includes(v ?? "");

export const reportDef = (key: ReportKey): ReportDef => REPORTS.find((r) => r.key === key)!;

/** The garage's setup that hides a report: the stock reports need counted stock (Track Inventory). */
export type ReportSetup = { trackQuantity: boolean };
const ALL_ON: ReportSetup = { trackQuantity: true };

/** Whether the garage's setup leaves this report out, whoever asks. */
export const reportHidden = (key: ReportKey, setup: ReportSetup) => Boolean(reportDef(key).countedStock) && !setup.trackQuantity;

/** Can this person open (`view`) or download (`export`) the report? */
export function canReport(access: Access | null | undefined, key: ReportKey, right: "view" | "export" = "view", setup: ReportSetup = ALL_ON): boolean {
  if (reportHidden(key, setup)) return false;
  return can(access, "reports", right) && can(access, reportDef(key).source, "view");
}

/** Reports this person can open, in menu order. */
export const visibleReports = (access: Access | null | undefined, setup: ReportSetup = ALL_ON) => REPORTS.filter((r) => canReport(access, r.key, "view", setup));

/** Query string that keeps the period and branch across report tabs, export and print. Defaults are left out. */
export function reportQuery(f: Pick<OverviewFilters, "period" | "branch">, activeBranchId: string, periodic = true): string {
  const q = new URLSearchParams();
  if (periodic && f.period !== DEFAULT_PERIOD) q.set("period", f.period);
  if (f.branch !== activeBranchId) q.set("branch", f.branch);
  return q.toString();
}

/** "1 Dec 2026 – 31 Dec 2026" phrasing lives with the overview; reports reuse its periods. */
export type ReportPeriod = OverviewPeriod;

/** Turnaround buckets, in days from check-in to delivery. */
export const TURNAROUND_BUCKETS = [
  { key: "d1", label: "Within 1 Day", maxDays: 1 },
  { key: "d3", label: "1 to 3 Days", maxDays: 3 },
  { key: "d7", label: "3 to 7 Days", maxDays: 7 },
  { key: "more", label: "Over 7 Days", maxDays: null },
] as const;
export type TurnaroundBucket = (typeof TURNAROUND_BUCKETS)[number]["key"];

/** A part is slow-moving once nothing has been fitted or sold for this many days. */
export const SLOW_DAYS = 90;

/** How long slow-moving parts have sat, in days since they were last used. */
export const IDLE_BUCKETS = [
  { key: "d180", label: "90 to 180 Days", maxDays: 180 },
  { key: "d365", label: "180 Days to 1 Year", maxDays: 365 },
  { key: "more", label: "Over 1 Year", maxDays: null },
] as const;
export type IdleBucket = (typeof IDLE_BUCKETS)[number]["key"];
