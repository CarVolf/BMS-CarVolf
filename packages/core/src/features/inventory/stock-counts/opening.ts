import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { branch, part, stockCount, stockCountLine } from "@bms-carvolf/database/schema";
import type { DbOrTx, Tx } from "../../../server/db/types";
import { applyOpeningCount } from "../../../server/inventory/stock";
import { notify } from "../../notifications/notify";
import type { OpeningCount } from "./opening-note";
import { StockCountError } from "./service";

/*
 * Opening counts: what a garage that doesn't count stock yet found on its shelves. They change
 * nothing until a CarVolf Super Admin turns on Track Inventory (features/settings/stock-tracking.ts),
 * which sets each branch's stock from its count in the same transaction.
 */

/** The garage's open opening counts, at branches still in use. */
export async function openingCounts(conn: DbOrTx, garageId: string): Promise<(OpeningCount & { branchId: string })[]> {
  const rows = await conn
    .select({
      id: stockCount.id,
      number: stockCount.number,
      branchId: stockCount.branchId,
      branchName: branch.name,
      status: stockCount.status,
      submittedAt: stockCount.submittedAt,
      counted: sql<number>`(select count(*)::int from ${stockCountLine} l where l.count_id = "stock_count"."id")`,
      left: sql<number>`(select count(*)::int from ${part} p where p.garage_id = "stock_count"."garage_id" and p.deleted_at is null
        and not exists (select 1 from ${stockCountLine} l where l.count_id = "stock_count"."id" and l.part_id = p.id))`,
    })
    .from(stockCount)
    .innerJoin(branch, eq(branch.id, stockCount.branchId))
    .where(
      and(eq(stockCount.garageId, garageId), eq(stockCount.kind, "opening"), inArray(stockCount.status, ["counting", "submitted"]), eq(branch.status, "active"), isNull(branch.deletedAt)),
    )
    .orderBy(asc(branch.name), asc(stockCount.id));
  return rows.map((r) => ({ ...r, status: r.status as OpeningCount["status"], submittedAt: r.submittedAt ? new Date(r.submittedAt).toISOString() : null }));
}

/**
 * Lock the garage's branches, so no count can start (and none can be half entered) while tracking
 * is switched on. Starting a count takes the same lock before it reads the setting.
 */
export async function lockForOpening(tx: Tx, garageId: string): Promise<void> {
  await tx.select({ id: branch.id }).from(branch).where(eq(branch.garageId, garageId)).orderBy(asc(branch.id)).for("update");
  await tx
    .select({ id: stockCount.id })
    .from(stockCount)
    .where(and(eq(stockCount.garageId, garageId), eq(stockCount.kind, "opening"), inArray(stockCount.status, ["counting", "submitted"])))
    .orderBy(asc(stockCount.id))
    .for("update");
  const busy = (await openingCounts(tx, garageId)).find((c) => c.status === "counting");
  if (busy) throw new StockCountError(`${busy.number} at ${busy.branchName} is still being counted. Ask the garage to submit or cancel it first.`);
}

export type AppliedOpening = { number: string; branchName: string; parts: number };

/** Set stock from every submitted opening count. Call after `lockForOpening`, once tracking is on. */
export async function applyOpeningCounts(tx: Tx, actor: { garageId: string; userId: string }): Promise<AppliedOpening[]> {
  const done: AppliedOpening[] = [];
  for (const c of await openingCounts(tx, actor.garageId)) {
    await applyOpeningCount(tx, { garageId: actor.garageId, branchId: c.branchId, userId: actor.userId }, { countId: c.id, note: c.number });
    await tx
      .update(stockCount)
      .set({ status: "approved", closedBy: actor.userId, closedAt: sql`now()` })
      .where(and(eq(stockCount.id, c.id), eq(stockCount.garageId, actor.garageId)));
    await notify(tx, { user: { id: actor.userId }, garage: { id: actor.garageId } }, {
      event: "stock_updated",
      module: "inventory",
      branchId: c.branchId,
      title: "Track Inventory is on",
      body: `Stock at ${c.branchName} was set from ${c.number}: ${c.counted} ${c.counted === 1 ? "part" : "parts"} counted${c.left ? `, ${c.left} not counted start at zero` : ""}`,
      entityType: "stock_count",
      entityId: c.id,
    });
    done.push({ number: c.number, branchName: c.branchName, parts: c.counted });
  }
  return done;
}
