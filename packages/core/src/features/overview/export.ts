import { paiseToCsv, toCsv } from "../../lib/csv";
import { monthLabel } from "../payments/periods";
import { addDays } from "./periods";
import type { Headline, MonthPoint, Range } from "./queries";

/**
 * Overview CSV: the period's headline numbers, then the six-month series, as two blocks
 * separated by a blank line. Money is rupees with two decimals so spreadsheets read numbers.
 */
export function overviewCsv(o: { garage: string; branch: string; period: string; line?: string; range: Range; headline: Headline; series: MonthPoint[] }): string {
  const h = o.headline;
  const summary = toCsv(
    ["Metric", "Value"],
    [
      ["Garage", o.garage],
      ["Branch", o.branch],
      ["Period", o.period],
      ...(o.line ? [["Product Line", o.line]] : []),
      ["From", o.range.from],
      ["To", addDays(o.range.to, -1)],
      ["Total Revenue (issued in period)", paiseToCsv(h.revenue.value)],
      ["Invoices Issued (in period)", h.revenue.invoices],
      ["Active Jobs (now)", h.activeJobs.value],
      ["Awaiting Parts (now)", h.activeJobs.awaitingParts],
      ["Vehicles in Workshop (now)", h.workshop.value],
      ["Ready for Delivery (now)", h.workshop.ready],
      ["Pending Payments (now)", paiseToCsv(h.pending.value)],
      ["Invoices with Balance Due (now)", h.pending.invoices],
      ["Overdue Invoices (now)", h.pending.overdue],
    ],
  );
  const series = toCsv(
    ["Month", "Invoiced", "Collected"],
    o.series.map((m) => [monthLabel(m.month), paiseToCsv(m.invoiced), paiseToCsv(m.collected)]),
  );
  return `${summary}\r\n${series}`;
}
