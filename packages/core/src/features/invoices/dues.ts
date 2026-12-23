import { and, eq, sql, type SQL } from "drizzle-orm";
import { invoice } from "@bms-carvolf/database/schema";

/*
 * What is still owed, by who owes it. Every query that lists or adds up dues goes through here, so
 * none can count an insurer's debt as the customer's by leaving the payer out: a guardrail test
 * (invoice-payer.test.ts) refuses the balance written anywhere else in a query.
 */

export type Payer = (typeof invoice.payer.enumValues)[number];

/** Money still due on one invoice row. Same text as the open-dues index, so Postgres can use it. */
export const balanceSql = sql<string>`${invoice.total} - ${invoice.amountPaid}`;

/** Sum of what is still due. Pair it with `owedBy`. */
export const balanceSum = sql<string>`coalesce(sum(${balanceSql}), 0)`;

/** Issued invoices with money due from this payer. Add the garage, and the branch where it applies. */
export function owedBy(payer: Payer): SQL {
  return and(eq(invoice.status, "issued"), eq(invoice.payer, payer), sql`${balanceSql} > 0`)!;
}
