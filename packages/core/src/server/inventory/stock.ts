import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { stockCountLine, stockLevel, stockMovement, part } from "@bms-carvolf/database/schema";
import type { Tx } from "../db/types";
import { BATCHES_ENABLED, STOCK_COST_ENABLED } from "@bms-carvolf/config/inventory";
import { formatQty, fromMilli, toMilli } from "../../lib/quantity";
import { BatchError, put, reconcile, take, type BatchKey, type BatchPart } from "../../lib/stock-batches";
import { costIn, costOut, mulDiv, startCost, type CostIn, type StockCost } from "../../lib/stock-cost";
import { arrivedIn, emptyBatches, owedBack, readBatches, resetBranchBatches, writeBatches, type Receipt } from "./batches";
import { notify } from "../../features/notifications/notify";
import { crossedReorderLevel } from "../../features/notifications/rules";
import { getInventorySettings } from "../../features/settings/settings-store";

/**
 * The only way stock changes. Every function runs inside the caller's transaction, locks
 * the (part, branch) stock row, writes an append-only stock_movement, and updates the
 * stock_level cache, so ledger and levels can never disagree.
 *
 * Invariants: reserved ≥ 0. Ordinary removals keep on_hand ≥ reserved ≥ 0. The one exception is
 * a job card force-closed with parts pending (issueShortStock): it issues what wasn't in stock,
 * so on_hand (and available) can go negative until goods are received. Additions are always
 * allowed, so a receipt pays the deficit back.
 *
 * Every change goes through moveStock, which also keeps what the stock cost (lib/stock-cost.ts),
 * once STOCK_COST_ENABLED is on, and which batches it moved, for parts that keep them
 * (lib/stock-batches.ts, BATCHES_ENABLED).
 *
 * Garages that don't track quantities (Track Inventory, set per garage by a CarVolf Super Admin, trackQuantity off, the default):
 * nothing is reserved, issued or counted and no ledger row is written. Reservations report the
 * whole quantity as held, so job card lines are never short and never block; receiving goods
 * marks the part In Stock (part.is_available). The setting is read fresh inside the caller's
 * transaction. Switching it re-syncs open job cards (features/job-sheets/stock-mode.ts).
 */

export type StockReason = (typeof stockMovement.reason.enumValues)[number];

export class StockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StockError";
  }
}

/** Only expired stock is left. Someone with the right can allow it, with a reason. */
export class ExpiredStockError extends StockError {}

type Scope = { garageId: string; branchId: string; partId: string; userId?: string | null };
type Ref = { refType?: string; refId?: string; note?: string };
export type Level = { onHand: string; reserved: string; available: string };

type PartInfo = { id: string; name: string; partNumber: string; unit: string; reorderLevel: string | null; purchasePrice: number | null; trackBatches: boolean; live: boolean };
type Locked = { onHand: number; reserved: number; cost: StockCost; part: PartInfo };

const NO_COST: StockCost = { value: null, unit: null };

const UNTRACKED: Level = { onHand: "0", reserved: "0", available: "0" };

/** Whether this garage counts stock. Read inside the transaction so a save and a stock move can't disagree. */
export async function isStockTracked(tx: Tx, garageId: string): Promise<boolean> {
  return (await getInventorySettings(garageId, tx)).trackQuantity;
}

/** Untracked mode still refuses another garage's part. */
async function assertOwned(tx: Tx, s: Scope): Promise<void> {
  const [owned] = await tx.select({ id: part.id }).from(part).where(and(eq(part.id, s.partId), eq(part.garageId, s.garageId)));
  if (!owned) throw new StockError("Part not found in this garage.");
}

/** Ensure the row exists, then lock it for the rest of the transaction. */
async function lockLevel(tx: Tx, s: Scope): Promise<Locked> {
  const [owned] = await tx
    .select({
      id: part.id,
      name: part.name,
      partNumber: part.partNumber,
      unit: part.unit,
      reorderLevel: part.reorderLevel,
      purchasePrice: part.purchasePrice,
      trackBatches: part.trackBatches,
      live: sql<boolean>`(${part.deletedAt} is null and ${part.isActive})`,
    })
    .from(part)
    .where(and(eq(part.id, s.partId), eq(part.garageId, s.garageId)))
    // The part before its stock, as a delete does. Its ledger row takes this lock anyway.
    .for("key share");
  if (!owned) throw new StockError("Part not found in this garage.");
  await tx.insert(stockLevel).values({ garageId: s.garageId, partId: s.partId, branchId: s.branchId }).onConflictDoNothing();
  const [row] = await tx
    .select({ onHand: stockLevel.onHand, reserved: stockLevel.reserved, value: stockLevel.value, unitCost: stockLevel.unitCost })
    .from(stockLevel)
    .where(and(eq(stockLevel.garageId, s.garageId), eq(stockLevel.partId, s.partId), eq(stockLevel.branchId, s.branchId)))
    .for("update");
  if (BATCHES_ENABLED) {
    // Read again now that the row is ours: batches may have been turned on or off while we waited.
    const [now] = await tx.select({ trackBatches: part.trackBatches }).from(part).where(and(eq(part.id, s.partId), eq(part.garageId, s.garageId)));
    if (now) owned.trackBatches = now.trackBatches;
  }
  return { onHand: toMilli(row!.onHand), reserved: toMilli(row!.reserved), cost: STOCK_COST_ENABLED ? { value: row!.value, unit: row!.unitCost } : NO_COST, part: owned };
}

/**
 * Low stock: when this change takes available from above the reorder level (none = 0) to at
 * or below it, notify inventory viewers of the branch. Fires on the crossing only.
 */
async function alertOnCrossing(tx: Tx, s: Scope, before: Locked, onHand: number, reserved: number) {
  const p = before.part;
  if (!p.live) return;
  const reorder = p.reorderLevel == null ? 0 : toMilli(p.reorderLevel);
  const after = onHand - reserved;
  if (!crossedReorderLevel(before.onHand - before.reserved, after, reorder)) return;
  await notify(tx, { user: s.userId ? { id: s.userId } : null, garage: { id: s.garageId } }, {
    event: "low_stock",
    module: "inventory",
    branchId: s.branchId,
    severity: after <= 0 ? "critical" : "warning",
    title: after <= 0 ? `Out of stock: ${p.name}` : `Low stock: ${p.name}`,
    body: `${p.partNumber} · ${formatQty(fromMilli(after), p.unit)} available${p.reorderLevel ? `, reorder at ${formatQty(p.reorderLevel, p.unit)}` : ""}`,
    entityType: "part",
    entityId: p.id,
  });
}

/** `alert` false: the caller tells people once for the whole document (a stock count), not per part. */
async function writeLevel(tx: Tx, s: Scope, onHand: number, reserved: number, before: Locked, alert = true, cost = before.cost): Promise<Level> {
  await tx
    .update(stockLevel)
    .set({ onHand: fromMilli(onHand), reserved: fromMilli(reserved), value: cost.value, unitCost: cost.unit, updatedAt: sql`now()` })
    .where(and(eq(stockLevel.garageId, s.garageId), eq(stockLevel.partId, s.partId), eq(stockLevel.branchId, s.branchId)));
  if (alert) await alertOnCrossing(tx, s, before, onHand, reserved);
  return { onHand: fromMilli(onHand), reserved: fromMilli(reserved), available: fromMilli(onHand - reserved) };
}

type Move = Ref & {
  /** Signed, in thousandths. */
  quantity: number;
  reason: StockReason;
  /** Goods in: the price paid per unit. Goods out leave at the average, whatever is given. */
  unitCost?: number | null;
  /** Goods in: what all of them cost together, when that is known exactly (a branch transfer). */
  totalCost?: number | null;
  /** Job card reservations after the move, in thousandths. */
  reserved: number;
  alert?: boolean;
} & BatchChoice;

/** For parts that keep batches; ignored for the rest. */
export type BatchChoice = {
  /** Goods in: the batch they arrived in. */
  batch?: BatchKey | null;
  /** Goods out: take from this batch first, then as usual. Skipped if it has expired and that isn't allowed. */
  firstBatch?: string | null;
  /** Goods out: the batches picked, instead of the earliest expiry. */
  batches?: { batchId: string; quantity: string }[];
  /** Goods out: take first from the batches this receipt came in on. */
  arrivedOn?: Receipt;
  /** Goods out for use: take expired stock too. The caller has checked the right and has a reason. */
  allowExpired?: boolean;
  /** Goods out: more may leave than there is (a job card closed with its part pending). */
  mayGoShort?: boolean;
};

/** The one place stock on hand changes: the ledger row, the level and the cost, together. */
async function moveStock(tx: Tx, s: Scope, level: Locked, m: Move): Promise<Level> {
  let cost = NO_COST;
  let moved = { value: null as number | null, unit: m.unitCost ?? null };
  if (STOCK_COST_ENABLED) {
    const from = startCost(level.cost, level.onHand, level.part.purchasePrice);
    const r = m.quantity > 0 ? costIn(from, level.onHand, m.quantity, m.totalCost != null ? { total: m.totalCost } : m.unitCost != null ? { unit: m.unitCost } : await costItLeftAt(tx, s, m)) : costOut(from, level.onHand, -m.quantity);
    cost = r.after;
    moved = r.moved;
  }
  const parts = BATCHES_ENABLED && level.part.trackBatches ? await moveBatches(tx, s, level, m) : [{ batchId: null, quantity: m.quantity }];
  // One ledger row per batch. They share the value out exactly: the last takes what is left of it.
  let valueLeft = moved.value;
  let quantityLeft = m.quantity;
  for (const p of parts) {
    const value = valueLeft === null ? null : mulDiv(valueLeft, p.quantity, quantityLeft);
    await insertMovement(tx, s, p.quantity, m.reason, { ...m, unitCost: moved.unit, value, batchId: p.batchId });
    quantityLeft -= p.quantity;
    if (value !== null) valueLeft! -= value;
  }
  return writeLevel(tx, s, level.onHand + m.quantity, m.reserved, level, m.alert ?? true, cost);
}

/** Goods that leave to be used or sold can't be expired; writing off, returning and correcting can take them. */
const FOR_USE: StockReason[] = ["used_in_service", "counter_sale", "transfer_out"];

/** Picks the batches a movement touches and moves them. */
async function moveBatches(tx: Tx, s: Scope, level: Locked, m: Move): Promise<{ batchId: string | null; quantity: number }[]> {
  const batches = await loadBatches(tx, s, level.onHand);
  let parts: BatchPart[];
  if (m.quantity > 0) {
    parts = put(batches, m.quantity, m.batch ?? null, m.batch ? [] : await owedBack(tx, s, m));
  } else {
    try {
      parts = take(batches, -m.quantity, { forUse: FOR_USE.includes(m.reason), allowExpired: m.allowExpired, mayGoShort: m.mayGoShort, prefer: m.firstBatch ? [m.firstBatch] : m.arrivedOn && (await arrivedIn(tx, s, m.arrivedOn)), chosen: m.batches?.map((b) => ({ batchId: b.batchId, quantity: toMilli(b.quantity) })) });
    } catch (err) {
      if (!(err instanceof BatchError)) throw err;
      if (err.kind === "expired") throw new ExpiredStockError(`${level.part.name}: only expired stock is left (${formatQty(fromMilli(err.quantity), level.part.unit)}).`);
      throw new StockError(err.message);
    }
  }
  return writeBatches(tx, s, parts);
}

/** The part's batches, made to add up to its stock first: a part that has just started keeping them has none. */
async function loadBatches(tx: Tx, s: Scope, onHand: number) {
  const batches = await readBatches(tx, s);
  const missing = reconcile(batches, onHand);
  if (missing.length) {
    await writeBatches(tx, s, missing);
    return readBatches(tx, s);
  }
  return batches;
}

/** Goods coming back on the document they left on (a voided counter sale, a cancelled return) cost what they left at. */
async function costItLeftAt(tx: Tx, s: Scope, m: Move): Promise<CostIn | null> {
  if (!m.refType || !m.refId || m.reason === "purchase_receipt") return null;
  const [out] = await tx
    .select({ quantity: sql<string | null>`sum(${stockMovement.quantity})`, value: sql<string | null>`sum(${stockMovement.value})`, uncosted: sql<number>`count(*) filter (where ${stockMovement.value} is null)::int` })
    .from(stockMovement)
    .where(and(eq(stockMovement.garageId, s.garageId), eq(stockMovement.branchId, s.branchId), eq(stockMovement.partId, s.partId), eq(stockMovement.refType, m.refType), eq(stockMovement.refId, m.refId), sql`${stockMovement.quantity} < 0`));
  if (!out?.quantity || out.value === null || out.uncosted > 0) return null;
  const left = -toMilli(out.quantity);
  const value = -Number(out.value);
  return { total: left === m.quantity ? value : Math.round((value / left) * m.quantity) };
}

async function insertMovement(tx: Tx, s: Scope, quantityMilli: number, reason: StockReason, ref: Ref & { unitCost?: number | null; value?: number | null; batchId?: string | null }) {
  await tx.insert(stockMovement).values({
    garageId: s.garageId,
    branchId: s.branchId,
    partId: s.partId,
    quantity: fromMilli(quantityMilli),
    reason,
    unitCost: ref.unitCost ?? null,
    value: ref.value ?? null,
    batchId: ref.batchId ?? null,
    refType: ref.refType ?? null,
    refId: ref.refId ?? null,
    note: ref.note ?? null,
    createdBy: s.userId ?? null,
  });
}

const IN_REASONS: StockReason[] = ["opening", "purchase_receipt", "customer_return", "returned_from_service", "transfer_in", "correction"];
const OUT_REASONS: StockReason[] = ["damaged", "transfer_out", "correction", "used_in_service", "counter_sale", "supplier_return"];

/**
 * Add (+) or remove (−) stock on hand. Removals can't take on_hand below what's reserved
 * for open job cards, and never below zero. Additions are always allowed, even when stock is
 * negative after a force-closed job card.
 */
export async function adjustStock(
  tx: Tx,
  s: Scope,
  change: { quantity: string; reason: StockReason; unitCost?: number | null; totalCost?: number | null } & Ref & Omit<BatchChoice, "mayGoShort">,
): Promise<Level> {
  const qty = toMilli(change.quantity);
  if (qty === 0) throw new StockError("Quantity can't be zero.");
  if (qty > 0 && !IN_REASONS.includes(change.reason)) throw new StockError(`"${change.reason}" can't add stock.`);
  if (qty < 0 && !OUT_REASONS.includes(change.reason)) throw new StockError(`"${change.reason}" can't remove stock.`);
  if (!(await isStockTracked(tx, s.garageId))) {
    await assertOwned(tx, s);
    // Goods in (receipt, return, Part In) put the part back in stock; goods out change nothing.
    if (qty > 0) await tx.update(part).set({ isAvailable: true, updatedAt: sql`now()` }).where(and(eq(part.id, s.partId), eq(part.garageId, s.garageId), eq(part.isAvailable, false)));
    return UNTRACKED;
  }
  const level = await lockLevel(tx, s);
  const onHand = level.onHand + qty;
  if (qty < 0) {
    if (onHand < 0) throw new StockError(`Only ${fromMilli(Math.max(level.onHand, 0))} in stock.`);
    if (onHand < level.reserved) {
      throw new StockError(`${fromMilli(level.reserved)} is reserved for open job cards; only ${fromMilli(Math.max(level.onHand - level.reserved, 0))} can be removed.`);
    }
  }
  return moveStock(tx, s, level, { ...change, quantity: qty, reserved: level.reserved });
}

/** Receive goods against a purchase order line. */
export async function receiveStock(tx: Tx, s: Scope, r: { quantity: string; unitCost?: number | null; purchaseOrderLineId: string; note?: string; batch?: BatchKey | null }): Promise<Level> {
  return adjustStock(tx, s, {
    quantity: r.quantity,
    batch: r.batch,
    reason: "purchase_receipt",
    unitCost: r.unitCost,
    refType: "purchase_order_line",
    refId: r.purchaseOrderLineId,
    note: r.note,
  });
}

/**
 * Hold stock for a job card line. Reserves what's available and reports the shortfall
 * (the line goes "pending" and can raise a purchase order). Reservations don't move stock,
 * so no ledger row is written.
 */
export async function reserveStock(tx: Tx, s: Scope, quantity: string): Promise<Level & { reserved: string; short: string; heldNow: string }> {
  const want = toMilli(quantity);
  if (want <= 0) throw new StockError("Quantity must be more than zero.");
  if (!(await isStockTracked(tx, s.garageId))) {
    await assertOwned(tx, s);
    return { ...UNTRACKED, heldNow: fromMilli(want), short: "0" };
  }
  const level = await lockLevel(tx, s);
  const hold = Math.min(want, Math.max(level.onHand - level.reserved, 0));
  const result = await writeLevel(tx, s, level.onHand, level.reserved + hold, level);
  return { ...result, heldNow: fromMilli(hold), short: fromMilli(want - hold) };
}

/** Give back a reservation (line removed, job cancelled or RWR). */
export async function releaseStock(tx: Tx, s: Scope, quantity: string): Promise<Level> {
  const qty = toMilli(quantity);
  if (!(await isStockTracked(tx, s.garageId))) return UNTRACKED;
  const level = await lockLevel(tx, s);
  if (qty <= 0 || qty > level.reserved) throw new StockError(`Can't release ${fromMilli(qty)}; ${fromMilli(level.reserved)} is reserved.`);
  return writeLevel(tx, s, level.onHand, level.reserved - qty, level);
}

/** Fit a reserved part: leaves the store (ledger: used_in_service). */
export async function issueReservedStock(tx: Tx, s: Scope, i: { quantity: string; workOrderLineId: string } & Pick<BatchChoice, "batches" | "firstBatch" | "allowExpired">): Promise<Level> {
  const qty = toMilli(i.quantity);
  if (!(await isStockTracked(tx, s.garageId))) return UNTRACKED;
  const level = await lockLevel(tx, s);
  if (qty <= 0 || qty > level.reserved) throw new StockError(`Only ${fromMilli(level.reserved)} is reserved for this part.`);
  return moveStock(tx, s, level, { quantity: -qty, reason: "used_in_service", refType: "work_order_line", refId: i.workOrderLineId, reserved: level.reserved - qty, batches: i.batches, firstBatch: i.firstBatch, allowExpired: i.allowExpired });
}

/**
 * Fit a part line that is only partly reserved (job card force-closed with the part pending).
 * The whole line quantity leaves the store in one used_in_service movement and the line's own
 * reservation is released, so on_hand can go below zero or below other cards' reservations.
 * Returns the quantity that was issued without stock to cover it.
 */
export async function issueShortStock(
  tx: Tx,
  s: Scope,
  i: { quantity: string; reservedQuantity: string; workOrderLineId: string; note?: string } & Pick<BatchChoice, "firstBatch" | "allowExpired">,
): Promise<Level & { issuedShort: string }> {
  const qty = toMilli(i.quantity);
  const held = toMilli(i.reservedQuantity);
  if (qty <= 0) throw new StockError("Quantity must be more than zero.");
  if (held < 0 || held > qty) throw new StockError(`Can't issue ${fromMilli(qty)} with ${fromMilli(held)} reserved.`);
  if (!(await isStockTracked(tx, s.garageId))) return { ...UNTRACKED, issuedShort: "0" };
  const level = await lockLevel(tx, s);
  if (held > level.reserved) throw new StockError(`Only ${fromMilli(level.reserved)} is reserved for this part.`);
  const coveredBefore = Math.max(level.onHand - level.reserved, 0);
  const result = await moveStock(tx, s, level, { quantity: -qty, reason: "used_in_service", refType: "work_order_line", refId: i.workOrderLineId, note: i.note, reserved: level.reserved - held, mayGoShort: true, firstBatch: i.firstBatch, allowExpired: i.allowExpired });
  // What the free stock couldn't cover: the line's own reservation plus whatever was free.
  const short = Math.max(qty - held - coveredBefore, 0);
  return { ...result, issuedShort: fromMilli(short) };
}

/**
 * Hold parts against deletion until the transaction ends, in id order. Saving a line that points at a
 * part takes this same light lock, one line at a time and in the document's order, so an action that
 * saves several such lines calls this first: a delete then waits for it, or it for the delete.
 *
 * Once per transaction, for every part it will touch: taking some now and more later can cross a
 * delete that has the later ones and waits for the first. "no key update" is for changing the parts
 * themselves, and lets one such action through at a time.
 */
export async function lockParts(tx: Tx, garageId: string, partIds: (string | null | undefined)[], strength: "key share" | "no key update" = "key share"): Promise<string[]> {
  const wanted = [...new Set(partIds.filter((id): id is string => !!id))];
  if (wanted.length === 0) return [];
  const own = await tx.select({ id: part.id }).from(part).where(and(eq(part.garageId, garageId), inArray(part.id, wanted))).orderBy(asc(part.id)).for(strength);
  return own.map((p) => p.id);
}

/**
 * Lock the stock of every part an action is about to touch at a branch, in part id order. Actions on
 * several parts call this first, whatever order they then work in: two of them sharing two parts would
 * otherwise each hold one and wait for the other. The parts themselves come first (`lockParts`), as in a
 * delete. Job cards are locked before this, never after.
 *
 * `incoming`: goods may come in. A garage that doesn't count stock then marks the parts In Stock, so
 * the parts are taken for changing.
 */
export async function lockStocks(tx: Tx, s: { garageId: string; branchId: string }, partIds: (string | null | undefined)[], incoming = false): Promise<void> {
  const tracked = await isStockTracked(tx, s.garageId);
  const own = await lockParts(tx, s.garageId, partIds, incoming && !tracked ? "no key update" : "key share");
  // One row can't be taken in the wrong order; the move locks it.
  if (own.length < 2 || !tracked) return;
  await tx.insert(stockLevel).values(own.map((partId) => ({ garageId: s.garageId, branchId: s.branchId, partId }))).onConflictDoNothing();
  await tx
    .select({ partId: stockLevel.partId })
    .from(stockLevel)
    .where(and(eq(stockLevel.garageId, s.garageId), eq(stockLevel.branchId, s.branchId), inArray(stockLevel.partId, own)))
    .orderBy(asc(stockLevel.partId))
    .for("update");
}

/** Locks a part's stock at a branch for the rest of the transaction and returns it. Job cards are locked before this, never after. */
export async function lockStock(tx: Tx, s: Scope): Promise<Level> {
  const { onHand, reserved } = await lockLevel(tx, s);
  return { onHand: fromMilli(onHand), reserved: fromMilli(reserved), available: fromMilli(onHand - reserved) };
}

/**
 * Correct a part to what a stock count found (ledger: correction). `difference` is counted minus
 * what the system had when it was counted, so moves made since then stay. When fewer are left than
 * job cards hold, `release` gives back that many reservations; the caller has already put those
 * lines back to pending. Sends no low-stock alert: approving a count sends one summary.
 */
export async function applyCount(tx: Tx, s: Scope, c: { difference: string; release?: string; countId: string; note: string }): Promise<Level> {
  const diff = toMilli(c.difference);
  const release = toMilli(c.release ?? "0");
  if (diff === 0) throw new StockError("This part was counted as the system had it.");
  if (!(await isStockTracked(tx, s.garageId))) throw new StockError("This garage doesn't count stock.");
  const level = await lockLevel(tx, s);
  const onHand = level.onHand + diff;
  const reserved = level.reserved - release;
  if (release < 0 || reserved < 0) throw new StockError(`Can't release ${fromMilli(release)}; ${fromMilli(level.reserved)} is reserved.`);
  // Only a removal can break these: an addition to stock already below zero is still a step up.
  if (diff < 0 && onHand < 0) throw new StockError(`${level.part.name}: stock moved since it was counted. Count it again.`);
  if (diff < 0 && onHand < reserved) throw new StockError(`${level.part.name}: ${fromMilli(reserved)} is held for job cards, more than the count found.`);
  return moveStock(tx, s, level, { quantity: diff, reason: "correction", refType: "stock_count", refId: c.countId, note: c.note, reserved, alert: false });
}

/** Rows per insert: well under Postgres's parameter limit. */
const BATCH = 1000;

/**
 * Set a branch's stock from its opening count, as counting is switched on. Every part becomes what
 * was counted, and parts nobody counted become zero: figures left from an earlier period aren't
 * trusted. The ledger gets the difference, so it still adds up to the stock. Nothing is held yet
 * (job cards reserve again right after), and one notification covers it, so no low-stock alerts.
 * Cost starts afresh too, from each part's purchase price.
 * Works on the whole branch at once: a catalogue can have thousands of parts.
 */
export async function applyOpeningCount(tx: Tx, s: { garageId: string; branchId: string; userId: string }, c: { countId: string; note: string }): Promise<void> {
  if (!(await isStockTracked(tx, s.garageId))) throw new StockError("This garage doesn't count stock.");
  const lines = await tx
    .select({ partId: stockCountLine.partId, counted: stockCountLine.counted })
    .from(stockCountLine)
    .where(and(eq(stockCountLine.countId, c.countId), eq(stockCountLine.garageId, s.garageId)));
  for (let i = 0; i < lines.length; i += BATCH) {
    await tx
      .insert(stockLevel)
      .values(lines.slice(i, i + BATCH).map((l) => ({ garageId: s.garageId, branchId: s.branchId, partId: l.partId })))
      .onConflictDoNothing();
  }
  const here = and(eq(stockLevel.garageId, s.garageId), eq(stockLevel.branchId, s.branchId));
  const levels = await tx
    .select({ partId: stockLevel.partId, onHand: stockLevel.onHand, cost: part.purchasePrice })
    .from(stockLevel)
    .innerJoin(part, eq(part.id, stockLevel.partId))
    .where(here)
    .orderBy(asc(stockLevel.partId))
    .for("update", { of: stockLevel });
  const counted = new Map(lines.map((l) => [l.partId, toMilli(l.counted)]));
  const moves = levels.map((l) => ({ ...l, diff: (counted.get(l.partId) ?? 0) - toMilli(l.onHand) })).filter((l) => l.diff !== 0);
  for (let i = 0; i < moves.length; i += BATCH) {
    await tx.insert(stockMovement).values(
      moves.slice(i, i + BATCH).map((m) => ({
        garageId: s.garageId,
        branchId: s.branchId,
        partId: m.partId,
        quantity: fromMilli(m.diff),
        reason: m.diff > 0 ? ("opening" as const) : ("correction" as const),
        unitCost: m.diff > 0 ? m.cost : null,
        refType: "stock_count",
        refId: c.countId,
        note: c.note,
        createdBy: s.userId,
      })),
    );
  }
  await tx
    .update(stockLevel)
    .set({
      onHand: sql`coalesce((select l.counted from ${stockCountLine} l where l.count_id = ${c.countId} and l.part_id = "stock_level"."part_id"), 0)`,
      reserved: "0",
      value: null,
      unitCost: null,
      updatedAt: sql`now()`,
    })
    .where(here);
  // Nobody counted by batch, so what each batch held before is no longer known.
  if (BATCHES_ENABLED) await resetBranchBatches(tx, s);
}

/** Current level without locking (for display). */
export async function readLevel(tx: Tx, s: Omit<Scope, "userId">): Promise<Level> {
  const [row] = await tx
    .select({ onHand: stockLevel.onHand, reserved: stockLevel.reserved })
    .from(stockLevel)
    .where(and(eq(stockLevel.partId, s.partId), eq(stockLevel.branchId, s.branchId), eq(stockLevel.garageId, s.garageId)));
  const onHand = row ? toMilli(row.onHand) : 0;
  const reserved = row ? toMilli(row.reserved) : 0;
  return { onHand: fromMilli(onHand), reserved: fromMilli(reserved), available: fromMilli(onHand - reserved) };
}

/** Where a part sits in a branch's store. Creates the level row if needed; never touches quantities. */
export async function setBinLocation(tx: Tx, s: Omit<Scope, "userId">, bin: { rack: string | null; shelf: string | null }) {
  await tx
    .insert(stockLevel)
    .values({ garageId: s.garageId, partId: s.partId, branchId: s.branchId, rack: bin.rack, shelf: bin.shelf })
    .onConflictDoUpdate({ target: [stockLevel.partId, stockLevel.branchId], set: { rack: bin.rack, shelf: bin.shelf, updatedAt: sql`now()` } });
}

/**
 * Start or stop keeping batches for a part. Starting puts what each branch has in one unnumbered
 * batch; stopping empties the batches and keeps them for the history. Stock itself doesn't change.
 */
export async function setBatchTracking(tx: Tx, s: { garageId: string; partId: string }, on: boolean): Promise<void> {
  if (on && !BATCHES_ENABLED) throw new StockError("Batches aren't available yet.");
  const [row] = await tx
    .select({ on: part.trackBatches })
    .from(part)
    .where(and(eq(part.id, s.partId), eq(part.garageId, s.garageId)))
    // Not a full lock: a movement holding this part's stock still has to write its ledger row, which points at the part.
    .for("no key update");
  if (!row) throw new StockError("Part not found in this garage.");
  if (row.on === on) return;
  await tx.update(part).set({ trackBatches: on }).where(and(eq(part.id, s.partId), eq(part.garageId, s.garageId)));
  const levels = await tx
    .select({ branchId: stockLevel.branchId, onHand: stockLevel.onHand })
    .from(stockLevel)
    .where(and(eq(stockLevel.partId, s.partId), eq(stockLevel.garageId, s.garageId)))
    .orderBy(asc(stockLevel.branchId))
    .for("update");
  for (const l of levels) {
    const at = { ...s, branchId: l.branchId };
    // Left from an earlier time: which batches they are now isn't known.
    await emptyBatches(tx, at);
    if (on) await loadBatches(tx, at, toMilli(l.onHand));
  }
}

/**
 * Say which batches a part's stock at one branch is made of: after a count, or for stock from before
 * the part kept batches. It must add up to what is on hand, which doesn't change, so nothing is
 * written to the ledger. Returns what the batches were.
 */
export async function assignBatches(tx: Tx, s: Scope, lines: (BatchKey & { quantity: string })[]): Promise<(BatchKey & { quantity: string })[]> {
  if (!BATCHES_ENABLED) throw new StockError("Batches aren't available yet.");
  if (!(await isStockTracked(tx, s.garageId))) throw new StockError("This garage doesn't count stock.");
  const level = await lockLevel(tx, s);
  if (!level.part.trackBatches) throw new StockError(`${level.part.name} doesn't keep batches.`);
  if (level.onHand <= 0) throw new StockError(`There is no ${level.part.name} in stock at this branch.`);
  const sum = lines.reduce((n, l) => n + toMilli(l.quantity), 0);
  if (sum !== level.onHand) throw new StockError(`The batches add up to ${formatQty(fromMilli(sum), level.part.unit)}, and stock is ${formatQty(fromMilli(level.onHand), level.part.unit)}.`);
  const before = (await loadBatches(tx, s, level.onHand)).filter((b) => b.onHand !== 0);
  await emptyBatches(tx, s);
  const batches = await readBatches(tx, s);
  for (const l of lines) await writeBatches(tx, s, put(batches, toMilli(l.quantity), { batchNo: l.batchNo, expiresOn: l.expiresOn }));
  return before.map((b) => ({ batchNo: b.batchNo, expiresOn: b.expiresOn, quantity: fromMilli(b.onHand) }));
}
