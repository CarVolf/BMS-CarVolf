import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { job, part, stockCount, stockCountLine, stockLevel, user, workOrder, workOrderLine } from "@bms-carvolf/database/schema";
import { STOCK_COST_ENABLED } from "@bms-carvolf/config/inventory";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { db } from "../../../server/db";
import { requireModule } from "../../../server/auth/session";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { isUuid } from "../../../lib/validation";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { COUNT_STATUSES, type CountStatus, type ReviewView } from "./schemas";

/* Stock count reads. The list covers the active branch; a count opens only if its branch is one the person can see. */

const starter = alias(user, "count_starter");
const closer = alias(user, "count_closer");
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

export type CountRow = { id: string; number: string; kind: "opening" | "full" | "partial"; categories: string[] | null; status: CountStatus; startedAt: string; startedBy: string | null; counted: number; differences: number };

export async function listStockCounts(params: ListParams, filters: { status?: string }): Promise<{ rows: CountRow[]; total: number; open: { id: string; number: string } | null }> {
  const ctx = await requireModule("inventory");
  const here = and(eq(stockCount.garageId, ctx.garage.id), eq(stockCount.branchId, ctx.branch.id));
  const status = COUNT_STATUSES.find((s) => s === filters.status);
  const where = and(here, status ? eq(stockCount.status, status) : undefined, params.q ? ilike(stockCount.number, `%${params.q}%`) : undefined);
  const lines = db
    .select({
      countId: stockCountLine.countId,
      counted: count().as("counted"),
      differences: sql<number>`count(*) filter (where ${stockCountLine.counted} <> ${stockCountLine.onHandWhenCounted})`.as("differences"),
    })
    .from(stockCountLine)
    .where(eq(stockCountLine.garageId, ctx.garage.id))
    .groupBy(stockCountLine.countId)
    .as("l");
  const [rows, [totalRow], [open]] = await Promise.all([
    db
      .select({
        id: stockCount.id,
        number: stockCount.number,
        kind: stockCount.kind,
        categories: stockCount.categories,
        status: stockCount.status,
        startedAt: stockCount.createdAt,
        startedBy: starter.name,
        counted: lines.counted,
        differences: lines.differences,
      })
      .from(stockCount)
      .leftJoin(starter, eq(starter.id, stockCount.createdBy))
      .leftJoin(lines, eq(lines.countId, stockCount.id))
      .where(where)
      .orderBy(desc(stockCount.createdAt), desc(stockCount.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(stockCount).where(where),
    db.select({ id: stockCount.id, number: stockCount.number }).from(stockCount).where(and(here, inArray(stockCount.status, ["counting", "submitted"]))),
  ]);
  return {
    rows: rows.map((r) => ({ ...r, startedAt: iso(r.startedAt)!, counted: Number(r.counted ?? 0), differences: Number(r.differences ?? 0) })),
    total: totalRow!.n,
    open: open ?? null,
  };
}

/** Categories that have parts, for Start Count. */
export async function countCategories(): Promise<{ name: string; parts: number }[]> {
  const ctx = await requireModule("inventory");
  const rows = await db
    .select({ name: part.category, parts: count() })
    .from(part)
    .where(liveInGarage(part, ctx.garage.id, isNotNull(part.category)))
    .groupBy(part.category)
    .orderBy(asc(part.category));
  return rows.map((r) => ({ name: r.name!, parts: r.parts }));
}

type CountRecord = typeof stockCount.$inferSelect;

/** The parts this count covers, as the catalogue stands now. */
const inScope = (c: CountRecord): SQL => liveInGarage(part, c.garageId, c.categories ? inArray(part.category, c.categories) : undefined);
const lineOf = (c: CountRecord) => and(eq(stockCountLine.countId, c.id), eq(stockCountLine.partId, part.id));
const levelOf = (c: CountRecord) => and(eq(stockLevel.partId, part.id), eq(stockLevel.branchId, c.branchId), eq(stockLevel.garageId, c.garageId));
/** What a unit is worth: its average cost where stock carries one. An opening count starts cost afresh, from the purchase price. */
const unitWorth = (c: CountRecord) => (STOCK_COST_ENABLED && c.kind !== "opening" ? sql`coalesce(${stockLevel.unitCost}, ${part.purchasePrice})` : sql`${part.purchasePrice}`);
const diff = sql`(${stockCountLine.counted} - ${stockCountLine.onHandWhenCounted})`;

export async function getStockCount(id: string) {
  const ctx = await requireModule("inventory");
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({ count: stockCount, startedBy: starter.name, closedBy: closer.name })
    .from(stockCount)
    .leftJoin(starter, eq(starter.id, stockCount.createdBy))
    .leftJoin(closer, eq(closer.id, stockCount.closedBy))
    .where(and(eq(stockCount.id, id), eq(stockCount.garageId, ctx.garage.id)));
  const at = row && ctx.branches.find((b) => b.id === row.count.branchId);
  if (!row || !at) return null;
  const c = row.count;
  const [[scope], [sums]] = await Promise.all([
    db.select({ left: sql<number>`count(*) filter (where ${stockCountLine.id} is null)::int` }).from(part).leftJoin(stockCountLine, lineOf(c)).where(inScope(c)),
    db
      .select({
        counted: count(),
        more: sql<number>`count(*) filter (where ${diff} > 0)::int`,
        fewer: sql<number>`count(*) filter (where ${diff} < 0)::int`,
        value: sql<string>`coalesce(sum(round(${diff} * coalesce(${unitWorth(c)}, 0))), 0)::bigint`,
        unpriced: sql<number>`count(*) filter (where ${diff} <> 0 and ${unitWorth(c)} is null)::int`,
      })
      .from(stockCountLine)
      .innerJoin(part, eq(part.id, stockCountLine.partId))
      .leftJoin(stockLevel, levelOf(c))
      .where(and(eq(stockCountLine.countId, c.id), eq(stockCountLine.garageId, ctx.garage.id))),
  ]);
  return {
    ctx,
    count: c,
    branchName: at.name,
    startedBy: row.startedBy,
    closedBy: row.closedBy,
    totals: { counted: sums!.counted, left: scope!.left, more: sums!.more, fewer: sums!.fewer, value: Number(sums!.value), unpriced: sums!.unpriced },
  };
}
export type StockCountData = NonNullable<Awaited<ReturnType<typeof getStockCount>>>;

export type CountLineRow = {
  partId: string;
  name: string;
  partNumber: string;
  category: string | null;
  unit: string;
  /** Rack / shelf at the count's branch, so people can walk the store in order. */
  place: string | null;
  entry: { counted: string; onHand: string; difference: string; by: string | null; at: string } | null;
  /** Value of the difference at purchase price, in paise; null when the part has none. */
  value: number | null;
};

/**
 * One page of a count. `left`, `counted` and `differences` narrow it; without a view it is every
 * part covered. While counting the order follows the shelves; differences come largest value first.
 */
export async function countLines(c: CountRecord, params: ListParams, view: ReviewView | null, category?: string): Promise<{ rows: CountLineRow[]; total: number }> {
  const q = params.q;
  const search = q ? or(ilike(part.name, `%${q}%`), ilike(part.partNumber, `%${q}%`), ilike(stockLevel.rack, `%${q}%`)) : undefined;
  // What was counted is read from the lines, so a part archived since still shows.
  const covered = view === "counted" || view === "differences" ? and(eq(part.garageId, c.garageId), isNotNull(stockCountLine.id)) : inScope(c);
  const where = and(
    covered,
    view === "left" ? isNull(stockCountLine.id) : view === "differences" ? ne(stockCountLine.counted, stockCountLine.onHandWhenCounted) : undefined,
    category ? eq(part.category, category) : undefined,
    search,
  );
  const value = sql<string | null>`round(${diff} * ${unitWorth(c)})::bigint`;
  const order = view === "differences" ? [sql`abs(${value}) desc nulls first`, asc(part.name)] : [sql`${stockLevel.rack} asc nulls last`, sql`${stockLevel.shelf} asc nulls last`, asc(part.name)];
  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        partId: part.id,
        name: part.name,
        partNumber: part.partNumber,
        category: part.category,
        unit: part.unit,
        rack: stockLevel.rack,
        shelf: stockLevel.shelf,
        counted: stockCountLine.counted,
        onHand: stockCountLine.onHandWhenCounted,
        at: stockCountLine.countedAt,
        by: user.name,
        value,
      })
      .from(part)
      .leftJoin(stockCountLine, lineOf(c))
      .leftJoin(stockLevel, levelOf(c))
      .leftJoin(user, eq(user.id, stockCountLine.countedBy))
      .where(where)
      .orderBy(...order, asc(part.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(part).leftJoin(stockCountLine, lineOf(c)).leftJoin(stockLevel, levelOf(c)).where(where),
  ]);
  return {
    total: totalRow!.n,
    rows: rows.map((r) => ({
      partId: r.partId,
      name: r.name,
      partNumber: r.partNumber,
      category: r.category,
      unit: r.unit,
      place: [r.rack, r.shelf].filter(Boolean).join(" / ") || null,
      entry:
        r.counted === null
          ? null
          : { counted: fromMilli(toMilli(r.counted)), onHand: fromMilli(toMilli(r.onHand!)), difference: fromMilli(toMilli(r.counted) - toMilli(r.onHand!)), by: r.by, at: iso(r.at)! },
      value: r.value === null ? null : Number(r.value),
    })),
  };
}

export type CountImpact = {
  /** Job cards that would wait for parts again, newest first, as approving would choose them now. */
  cards: { id: string; number: string; parts: string[] }[];
  /** Parts more of which left the store since than the count found: approving is refused until they are counted again. */
  recount: string[];
};

/** What approving would do right now. A preview only: approving works it out again under locks. */
export async function countImpact(c: CountRecord): Promise<CountImpact> {
  const fewer = await db
    .select({
      partId: part.id,
      name: part.name,
      after: sql<string>`coalesce(${stockLevel.onHand}, 0) + ${diff}`,
      reserved: sql<string>`coalesce(${stockLevel.reserved}, 0)`,
    })
    .from(stockCountLine)
    .innerJoin(part, eq(part.id, stockCountLine.partId))
    .leftJoin(stockLevel, levelOf(c))
    .where(and(eq(stockCountLine.countId, c.id), eq(stockCountLine.garageId, c.garageId), sql`${diff} < 0`));
  const recount = fewer.filter((f) => toMilli(f.after) < 0).map((f) => f.name);
  const short = new Map(fewer.filter((f) => toMilli(f.after) >= 0 && toMilli(f.reserved) > toMilli(f.after)).map((f) => [f.partId, { name: f.name, milli: toMilli(f.reserved) - toMilli(f.after) }]));
  if (short.size === 0) return { cards: [], recount };
  const holding = await db
    .select({ id: workOrder.id, number: workOrder.number, partId: workOrderLine.partId, reserved: workOrderLine.reservedQuantity })
    .from(workOrderLine)
    .innerJoin(workOrder, eq(workOrder.id, workOrderLine.workOrderId))
    .innerJoin(job, eq(job.id, workOrder.jobId))
    .where(and(eq(workOrder.garageId, c.garageId), eq(job.branchId, c.branchId), inArray(workOrderLine.partId, [...short.keys()]), sql`${workOrderLine.reservedQuantity} > 0`))
    // The order lockSheetsForCount gives them up in.
    .orderBy(desc(workOrder.createdAt), desc(workOrder.id), desc(workOrderLine.id));
  const cards = new Map<string, { id: string; number: string; parts: string[] }>();
  for (const h of holding) {
    const s = short.get(h.partId!)!;
    if (s.milli <= 0) continue;
    s.milli -= toMilli(h.reserved);
    const card = cards.get(h.id) ?? { id: h.id, number: h.number, parts: [] };
    if (!card.parts.includes(s.name)) card.parts.push(s.name);
    cards.set(h.id, card);
  }
  return { cards: [...cards.values()], recount };
}
