import { paiseToCsv, toCsv } from "../../lib/csv";
import { monthLabel } from "../payments/periods";
import { addDays } from "./periods";
import type { Headline, InventoryFigures, MonthPoint, Range } from "./queries";

/** Parts to reorder, as the garage tracks them: by level, or marked by hand. */
export const LOW_LABEL = (tracked: boolean) => (tracked ? "Parts to Reorder" : "Parts Out of Stock");

/**
 * Overview CSV: the period's headline numbers, then the six-month series, as two blocks
 * separated by a blank line. `hasJobs` false leaves out the job figures
 * and `inventory` adds the stock ones, as the page does. Money is rupees with two decimals so spreadsheets read numbers.
 */
export function overviewCsv(o: { garage: string; branch: string; period: string; range: Range; headline: Headline; series: MonthPoint[]; hasJobs?: boolean; inventory?: InventoryFigures | null }): string {
  const h = o.headline;
  const summary = toCsv(
    ["Metric", "Value"],
    [
      ["Garage", o.garage],
      ["Branch", o.branch],
      ["Period", o.period],
      ["From", o.range.from],
      ["To", addDays(o.range.to, -1)],
      ["Total Revenue (issued in period)", paiseToCsv(h.revenue.value)],
      ["Invoices Issued (in period)", h.revenue.invoices],
      ...(o.hasJobs === false
        ? []
        : [
            ["Active Jobs (now)", h.activeJobs.value],
            ["Awaiting Parts (now)", h.activeJobs.awaitingParts],
            ["Vehicles in Workshop (now)", h.workshop.value],
            ["Ready for Delivery (now)", h.workshop.ready],
          ]),
      ...(o.inventory
        ? [
            [LOW_LABEL(o.inventory.tracked) + " (now)", o.inventory.low],
            ...(o.inventory.value === null ? [] : [["Stock Value (now)", paiseToCsv(o.inventory.value)]]),
            ["Purchase Orders Awaiting Delivery (now)", o.inventory.orders],
          ]
        : []),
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
