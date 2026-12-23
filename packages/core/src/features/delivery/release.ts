import { sql } from "drizzle-orm";
import { invoice } from "@bms-carvolf/database/schema";
import { isSettled } from "../invoices/billing";

/*
 * When a finished vehicle may leave, in one place. Its bill is cleared when
 *   - at least one invoice is issued, and
 *   - no draft is left, for either payer, and
 *   - every issued invoice the customer owes is paid or on Pay Later.
 * An insurer's payment neither holds a vehicle nor releases one: its invoice only has to be issued.
 *
 * `billHold` and `billClearedSql` are the same rule for a list in memory and for a query;
 * release-rule.test.ts checks that they agree. Void invoices don't count.
 */

export type ReleaseInvoice = { status: "draft" | "issued" | "void"; payer: "customer" | "insurer"; paymentStatus: "unpaid" | "partial" | "paid"; payLater: boolean };

const holds = (i: ReleaseInvoice) => i.status === "draft" || (i.payer === "customer" && !isSettled(i));

/** What still holds the vehicle, or null when it may leave. The customer's invoice is named first. */
export function billHold<T extends ReleaseInvoice>(invoices: readonly T[]): { invoice: T | null } | null {
  const open = invoices.filter((i) => i.status !== "void");
  if (open.length === 0) return { invoice: null };
  const holding = open.filter(holds);
  if (holding.length === 0) return null;
  return { invoice: holding.find((i) => i.payer === "customer") ?? holding[0]! };
}

/** The invoice to show for a job: the one holding the vehicle, else the customer's, else the insurer's. */
export function mainInvoice<T extends ReleaseInvoice>(invoices: readonly T[]): T | null {
  const open = invoices.filter((i) => i.status !== "void");
  return billHold(open)?.invoice ?? open.find((i) => i.payer === "customer") ?? open[0] ?? null;
}

/** The outer job is written out in full ("job"."id"); see CLAUDE.md on correlated subqueries. */
export const billClearedSql = sql<boolean>`(
  exists (select 1 from ${invoice} where ${invoice.jobId} = "job"."id" and ${invoice.garageId} = "job"."garage_id" and ${invoice.status} = 'issued')
  and not exists (select 1 from ${invoice} where ${invoice.jobId} = "job"."id" and ${invoice.garageId} = "job"."garage_id" and (
    ${invoice.status} = 'draft'
    or (${invoice.status} = 'issued' and ${invoice.payer} = 'customer' and ${invoice.paymentStatus} <> 'paid' and not ${invoice.payLater})
  ))
)`;
