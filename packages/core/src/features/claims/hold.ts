import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { insuranceClaim } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../server/db/types";
import { OPEN_CLAIM_STEPS } from "./schemas";

/**
 * Why repairs wait: the job has a cashless claim the insurer hasn't decided. Null when work can go
 * on, which is every job without a claim. Used where a job card opens and where one is finished; the
 * caller holds the job's lock, which every claim change takes first.
 */
export async function insurerHold(conn: DbOrTx, garageId: string, jobId: string): Promise<string | null> {
  const [c] = await conn
    .select({ number: insuranceClaim.number })
    .from(insuranceClaim)
    .where(and(eq(insuranceClaim.jobId, jobId), eq(insuranceClaim.garageId, garageId), eq(insuranceClaim.kind, "cashless"), inArray(insuranceClaim.status, [...OPEN_CLAIM_STEPS])));
  return c ? `The insurer hasn't decided cashless claim ${c.number}. Record their decision on the claim, or make it a reimbursement if the customer will pay.` : null;
}
