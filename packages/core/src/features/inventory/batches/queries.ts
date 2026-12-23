import "server-only";
import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { stockBatch, stockMovement } from "@bms-carvolf/database/schema";
import type { DbOrTx } from "../../../server/db/types";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { EXPIRY_ALERT_DAYS, type BatchView } from "./schemas";

/* Batch reads. The caller has passed its module check and gives its own garage and branch. */

const today = sql`(now() at time zone 'Asia/Kolkata')::date`;

/** What each part has at a branch by batch, in the order it would be used. */
export async function batchesOf(conn: DbOrTx, s: { garageId: string; branchId: string }, partIds: string[]): Promise<Map<string, BatchView[]>> {
  const out = new Map<string, BatchView[]>();
  if (partIds.length === 0) return out;
  const rows = await conn
    .select({
      id: stockBatch.id,
      partId: stockBatch.partId,
      batchNo: stockBatch.batchNo,
      expiresOn: stockBatch.expiresOn,
      onHand: stockBatch.onHand,
      expired: sql<boolean>`coalesce(${stockBatch.expiresOn} < ${today}, false)`,
      soon: sql<boolean>`coalesce(${stockBatch.expiresOn} between ${today} and ${today} + ${sql.raw(String(EXPIRY_ALERT_DAYS))}, false)`,
    })
    .from(stockBatch)
    .where(and(eq(stockBatch.garageId, s.garageId), eq(stockBatch.branchId, s.branchId), inArray(stockBatch.partId, partIds), ne(stockBatch.onHand, "0")))
    // Expired stock is skipped, so it comes last.
    .orderBy(sql`coalesce(${stockBatch.expiresOn} < ${today}, false)`, sql`${stockBatch.expiresOn} asc nulls last`, asc(stockBatch.receivedAt), asc(stockBatch.id));
  for (const { partId, ...b } of rows) out.set(partId, [...(out.get(partId) ?? []), { ...b, onHand: fromMilli(toMilli(b.onHand)) }]);
  return out;
}

/** Batches each job card line used, from the ledger. */
export async function batchesUsed(conn: DbOrTx, garageId: string, lineIds: string[]): Promise<Map<string, { batchNo: string | null; expiresOn: string | null; quantity: string }[]>> {
  const out = new Map<string, { batchNo: string | null; expiresOn: string | null; quantity: string }[]>();
  if (lineIds.length === 0) return out;
  const rows = await conn
    .select({ lineId: stockMovement.refId, batchNo: stockBatch.batchNo, expiresOn: stockBatch.expiresOn, quantity: sql<string>`-sum(${stockMovement.quantity})` })
    .from(stockMovement)
    .innerJoin(stockBatch, eq(stockBatch.id, stockMovement.batchId))
    .where(and(eq(stockMovement.garageId, garageId), eq(stockMovement.refType, "work_order_line"), inArray(stockMovement.refId, lineIds), isNotNull(stockMovement.batchId)))
    .groupBy(stockMovement.refId, stockBatch.batchNo, stockBatch.expiresOn)
    .orderBy(sql`${stockBatch.expiresOn} asc nulls last`, asc(stockBatch.batchNo));
  for (const { lineId, ...r } of rows) out.set(lineId!, [...(out.get(lineId!) ?? []), { ...r, quantity: fromMilli(toMilli(r.quantity)) }]);
  return out;
}
