import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { stockBatch, stockMovement } from "@bms-carvolf/database/schema";
import type { Tx } from "../db/types";
import { fromMilli, toMilli } from "../../lib/quantity";
import type { Batch, BatchKey, BatchPart } from "../../lib/stock-batches";

/*
 * Reading and writing stock_batch, for stock.ts only. The caller holds the part's stock_level row
 * for the branch, which is what keeps two movements of one part apart; batches need no lock of their own.
 */

type Place = { garageId: string; branchId: string; partId: string };
const at = (s: Place) => and(eq(stockBatch.garageId, s.garageId), eq(stockBatch.branchId, s.branchId), eq(stockBatch.partId, s.partId));

/** Every batch of the part at the branch, oldest first. Good through the date printed on it, in India. */
export async function readBatches(tx: Tx, s: Place): Promise<Batch[]> {
  const rows = await tx
    .select({
      id: stockBatch.id,
      batchNo: stockBatch.batchNo,
      expiresOn: stockBatch.expiresOn,
      onHand: stockBatch.onHand,
      expired: sql<boolean>`coalesce(${stockBatch.expiresOn} < (now() at time zone 'Asia/Kolkata')::date, false)`,
    })
    .from(stockBatch)
    .where(at(s))
    .orderBy(asc(stockBatch.receivedAt), asc(stockBatch.id));
  return rows.map((r) => ({ ...r, onHand: toMilli(r.onHand) }));
}

/** Apply the changes; new batches are created. Returns the parts with every batch's id. */
export async function writeBatches(tx: Tx, s: Place, parts: BatchPart[]): Promise<{ batchId: string; quantity: number }[]> {
  const out: { batchId: string; quantity: number }[] = [];
  for (const { batch, quantity } of parts) {
    let id = batch.id;
    if (id) {
      // Goods into an empty batch arrive now: it is as new as they are.
      await tx
        .update(stockBatch)
        .set({ onHand: sql`${stockBatch.onHand} + ${fromMilli(quantity)}::numeric`, ...(quantity > 0 && batch.onHand <= 0 ? { receivedAt: sql`clock_timestamp()` } : {}) })
        .where(and(eq(stockBatch.id, id), at(s)));
    } else {
      const [made] = await tx
        .insert(stockBatch)
        .values({ garageId: s.garageId, branchId: s.branchId, partId: s.partId, batchNo: batch.batchNo, expiresOn: batch.expiresOn, onHand: fromMilli(quantity), receivedAt: sql`clock_timestamp()` })
        .returning({ id: stockBatch.id });
      id = made!.id;
    }
    // The same object may be used again in this transaction.
    batch.id = id;
    batch.onHand += quantity;
    out.push({ batchId: id, quantity });
  }
  return out;
}

/**
 * Batches a document took this part from and hasn't given back yet, at any branch: a voided sale or
 * a cancelled return goes back where it came from, and a transfer arrives in the batches it left.
 */
export async function owedBack(tx: Tx, s: Place, ref: { refType?: string; refId?: string }): Promise<(BatchKey & { quantity: number })[]> {
  if (!ref.refType || !ref.refId) return [];
  const rows = await tx
    .select({ batchNo: stockBatch.batchNo, expiresOn: stockBatch.expiresOn, quantity: sql<string>`-sum(${stockMovement.quantity})` })
    .from(stockMovement)
    .innerJoin(stockBatch, eq(stockBatch.id, stockMovement.batchId))
    .where(and(eq(stockMovement.garageId, s.garageId), eq(stockMovement.partId, s.partId), eq(stockMovement.refType, ref.refType), eq(stockMovement.refId, ref.refId)))
    .groupBy(stockBatch.batchNo, stockBatch.expiresOn)
    .having(sql`sum(${stockMovement.quantity}) < 0`)
    .orderBy(sql`${stockBatch.expiresOn} asc nulls last`, asc(stockBatch.batchNo));
  return rows.map((r) => ({ ...r, quantity: toMilli(r.quantity) }));
}

/** The batches goods arrived in, for a receipt named by its document or its own ledger row. */
export async function arrivedIn(tx: Tx, s: Place, receipt: Receipt): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: stockMovement.batchId })
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.garageId, s.garageId),
        eq(stockMovement.branchId, s.branchId),
        eq(stockMovement.partId, s.partId),
        sql`${stockMovement.quantity} > 0`,
        "movementId" in receipt ? eq(stockMovement.id, receipt.movementId) : and(eq(stockMovement.refType, receipt.refType), eq(stockMovement.refId, receipt.refId)),
      ),
    );
  return rows.flatMap((r) => (r.id ? [r.id] : []));
}
export type Receipt = { movementId: string } | { refType: string; refId: string };

/** Empty the part's batches at a branch, keeping the rows for the history that points at them. */
export async function emptyBatches(tx: Tx, s: Place): Promise<void> {
  await tx.update(stockBatch).set({ onHand: "0" }).where(at(s));
}

/** For a whole branch at once, as an opening count replaces its stock: everything becomes unnumbered. */
export async function resetBranchBatches(tx: Tx, s: { garageId: string; branchId: string }): Promise<void> {
  await tx.update(stockBatch).set({ onHand: "0" }).where(and(eq(stockBatch.garageId, s.garageId), eq(stockBatch.branchId, s.branchId)));
  await tx.execute(sql`
    insert into stock_batch (id, garage_id, part_id, branch_id, on_hand)
    select gen_random_uuid(), l.garage_id, l.part_id, l.branch_id, l.on_hand
    from stock_level l join part p on p.id = l.part_id and p.track_batches
    where l.garage_id = ${s.garageId}::uuid and l.branch_id = ${s.branchId}::uuid and l.on_hand <> 0
    on conflict on constraint stock_batch_uq do update set on_hand = excluded.on_hand, received_at = now()`);
}
