import "server-only";
import { formatDate } from "@bms-carvolf/utils/format";
import { todayIST } from "../invoices/billing";
import { ALL_BRANCHES, addDays, OVERVIEW_PERIOD_LABELS, overviewRange, parseOverviewFilters, type OverviewFilters } from "../overview/periods";
import type { GarageContext } from "../../server/auth/session";
import { EXPORT_ROW_LIMIT } from "../../server/export";
import { collectionsReport, gstReport, salesReport, slowMovingReport, stockReport, turnaroundReport, type CollectionsReport, type GstReport, type Range, type SalesReport, type SlowReport, type Scope, type StockReport, type TurnaroundReport } from "./queries";
import { reportDef, reportQuery, type ReportKey } from "./reports";

/** Part and job rows the screen and the print view list; the CSV carries up to EXPORT_ROW_LIMIT. */
export const REPORT_SCREEN_ROWS = 100;
export { EXPORT_ROW_LIMIT };

export type ReportSetup = {
  filters: OverviewFilters;
  today: string;
  range: Range;
  scope: Scope;
  branchName: string;
  branchCode: string;
  /** "This Month", or "Today" for the stock snapshot. */
  periodLabel: string;
  /** "1 Dec 2026 – 31 Dec 2026", or "As of 3 Dec 2026". */
  span: string;
  /** Period and branch as a query string, defaults left out. */
  qs: string;
};

/**
 * Period and branch for a report from the URL. The branch must be one the person can see
 * (parseOverviewFilters falls back to the active branch otherwise).
 */
export function reportSetup(sp: Record<string, string | string[] | undefined> | URLSearchParams, ctx: GarageContext, key: ReportKey): ReportSetup {
  const today = todayIST();
  const filters = parseOverviewFilters(sp, ctx.branches, ctx.branch.id);
  const periodic = reportDef(key).periodic;
  const range = overviewRange(filters.period, today);
  const picked = ctx.branches.find((b) => b.id === filters.branch);
  const all = filters.branch === ALL_BRANCHES;
  const last = addDays(range.to, -1);
  return {
    filters,
    today,
    range,
    scope: { garageId: ctx.garage.id, branchIds: filters.branchIds },
    branchName: all ? "All Branches" : (picked?.name ?? ctx.branch.name),
    branchCode: all ? "all" : (picked?.code ?? ctx.branch.code),
    periodLabel: periodic ? OVERVIEW_PERIOD_LABELS[filters.period] : "Today",
    span: periodic ? (range.from === last ? formatDate(range.from) : `${formatDate(range.from)} – ${formatDate(last)}`) : `As of ${formatDate(today)}`,
    qs: reportQuery(filters, ctx.branch.id, periodic),
  };
}

export type LoadedReport =
  | { key: "sales"; data: SalesReport }
  | { key: "collections"; data: CollectionsReport }
  | { key: "gst"; data: GstReport }
  | { key: "stock"; data: StockReport }
  | { key: "slow-moving"; data: SlowReport }
  | { key: "turnaround"; data: TurnaroundReport };

/** Runs one report. `rows` caps the part and job lists (stock, slow-moving, turnaround). */
export async function loadReport(key: ReportKey, s: Scope, r: Range, rows: number): Promise<LoadedReport> {
  switch (key) {
    case "sales":
      return { key, data: await salesReport(s, r) };
    case "collections":
      return { key, data: await collectionsReport(s, r) };
    case "gst":
      return { key, data: await gstReport(s, r) };
    case "stock":
      return { key, data: await stockReport(s, rows) };
    case "slow-moving":
      return { key, data: await slowMovingReport(s, rows) };
    case "turnaround":
      return { key, data: await turnaroundReport(s, r, rows) };
  }
}
