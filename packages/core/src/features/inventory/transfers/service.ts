import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { branch, branchProduct, garage, part, stockMovement, stockTransfer, stockTransferLine } from "@bms-carvolf/database/schema";
import { branchAllows } from "@bms-carvolf/authorization/access";
import { moduleInLines, productLines } from "@bms-carvolf/config/products";
import type { DbOrTx, Tx } from "../../../server/db/types";
import type { GarageContext } from "../../../server/auth/session";
import { logActivity } from "../../../server/audit";
import { allocateNumber } from "../../../server/db/sequence";
import { adjustStock, isStockTracked, StockError } from "../../../server/inventory/stock";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { fillWaitingSheets, lockSheetsWaitingFor } from "../../job-sheets/service";
import { notify } from "../../notifications/notify";
import { GSTIN_MESSAGE, inTransit, sameGstin, type SettleValues, type TransferStatus, type TransferValues } from "./schemas";

/*
 * Branch transfers. Stock leaves the source on Send and reaches the destination on Receive, so goods
 * on the road belong to neither branch and every one of them must be accounted for: received, brought
 * back, or written off with a reason.
 *
 * Each side does its own part. The source sends, brings back and writes off; the destination receives.
 * A branch that says goods didn't arrive can't also write them off.
 *
 * Lock order: the transfer, then waiting job cards, then stock rows in part order.
 */

export type TransferActor = Pick<GarageContext, "user" | "garage" | "staff" | "branches">;
type TransferRow = typeof stockTransfer.$inferSelect;

export class TransferError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransferError";
  }
}

export type TransferBranch = { id: string; name: string; gstin: string | null };

/** Every branch of the garage that is in use and keeps stock, with the GSTIN it trades under. */
export async function transferBranches(conn: DbOrTx, garageId: string): Promise<TransferBranch[]> {
  const [rows, lines] = await Promise.all([
    conn
      .select({ id: branch.id, name: branch.name, gstin: branch.gstin, garageGstin: garage.gstin })
      .from(branch)
      .innerJoin(garage, eq(garage.id, branch.garageId))
      .where(and(eq(branch.garageId, garageId), eq(branch.status, "active"), isNull(branch.deletedAt)))
      .orderBy(asc(branch.name)),
    conn.select({ branchId: branchProduct.branchId, key: branchProduct.productKey }).from(branchProduct).where(eq(branchProduct.garageId, garageId)),
  ]);
  return rows
    .filter((b) => {
      const own = lines.filter((l) => l.branchId === b.id).map((l) => l.key);
      return own.length === 0 || moduleInLines("inventory", productLines(own));
    })
    .map(({ garageGstin, ...b }) => ({ ...b, gstin: b.gstin ?? garageGstin }));
}

const worksAt = (ctx: TransferActor, branchId: string) => ctx.branches.some((b) => b.id === branchId && branchAllows(b, "inventory"));

/** Both ends, checked: the source is one of the person's own, and the two trade under one GSTIN. */
async function checkRoute(tx: Tx, ctx: TransferActor, fromId: string, toId: string) {
  if (!worksAt(ctx, fromId)) throw new TransferError("Send from one of your own branches that keeps stock.");
  const all = await transferBranches(tx, ctx.garage.id);
  const from = all.find((b) => b.id === fromId);
  const to = all.find((b) => b.id === toId);
  if (!from || !to) throw new TransferError("Both branches must be open and keep stock.");
  if (from.id === to.id) throw new TransferError("Choose two different branches.");
  if (!sameGstin(from.gstin, to.gstin)) throw new TransferError(GSTIN_MESSAGE);
  return { from, to };
}

async function assertTracked(tx: Tx, garageId: string) {
  if (!(await isStockTracked(tx, garageId))) throw new TransferError("Transfers need stock to be counted. Ask CarVolf to turn on Track Inventory.");
}

async function lockTransfer(tx: Tx, ctx: TransferActor, id: string): Promise<TransferRow> {
  const [t] = await tx
    .select()
    .from(stockTransfer)
    .where(and(eq(stockTransfer.id, id), eq(stockTransfer.garageId, ctx.garage.id)))
    .for("update");
  if (!t || !(worksAt(ctx, t.fromBranchId) || worksAt(ctx, t.toBranchId))) throw new TransferError("This transfer no longer exists.");
  return t;
}

const STATUS_WORD: Record<TransferStatus, string> = { draft: "still a draft", sent: "already on its way", completed: "completed", cancelled: "cancelled" };
function expectStatus(t: TransferRow, status: TransferStatus) {
  if (t.status !== status) throw new TransferError(`${t.number} is ${STATUS_WORD[t.status]}.`);
}

const linesOf = (tx: Tx, garageId: string, transferId: string) =>
  tx
    .select({ line: stockTransferLine, name: part.name })
    .from(stockTransferLine)
    .innerJoin(part, and(eq(part.id, stockTransferLine.partId), eq(part.garageId, garageId)))
    .where(and(eq(stockTransferLine.transferId, transferId), eq(stockTransferLine.garageId, garageId)))
    .orderBy(asc(stockTransferLine.partId));

const plural = (n: number) => `${n} ${n === 1 ? "part" : "parts"}`;

/** Save a draft: nothing moves until it is sent. */
export async function saveTransfer(tx: Tx, ctx: TransferActor, id: string | null, v: Omit<TransferValues, "intent">): Promise<{ id: string; number: string }> {
  const g = ctx.garage.id;
  await assertTracked(tx, g);
  const existing = id ? await lockTransfer(tx, ctx, id) : null;
  if (existing) {
    expectStatus(existing, "draft");
    if (!worksAt(ctx, existing.fromBranchId)) throw new TransferError("Only the sending branch can change this transfer.");
  }
  const { from, to } = await checkRoute(tx, ctx, v.fromBranchId, v.toBranchId);
  const ids = v.lines.map((l) => l.partId);
  const found = await tx.select({ id: part.id }).from(part).where(and(eq(part.garageId, g), inArray(part.id, ids), isNull(part.deletedAt))).orderBy(asc(part.id)).for("key share");
  if (new Set(ids).size !== ids.length) throw new TransferError("A part is on this transfer twice.");
  if (found.length !== ids.length) throw new TransferError("A part on this transfer isn't in the catalogue.");
  let row = existing && { id: existing.id, number: existing.number };
  if (row) {
    await tx.update(stockTransfer).set({ fromBranchId: from.id, toBranchId: to.id, note: v.note ?? null }).where(and(eq(stockTransfer.id, row.id), eq(stockTransfer.garageId, g)));
    await tx.delete(stockTransferLine).where(and(eq(stockTransferLine.transferId, row.id), eq(stockTransferLine.garageId, g)));
  } else {
    const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "stock_transfer" });
    const [made] = await tx.insert(stockTransfer).values({ garageId: g, number, fromBranchId: from.id, toBranchId: to.id, note: v.note ?? null, createdBy: ctx.user.id }).returning({ id: stockTransfer.id });
    row = { id: made!.id, number };
  }
  await tx.insert(stockTransferLine).values(v.lines.map((l, i) => ({ garageId: g, transferId: row.id, partId: l.partId, quantity: l.quantity, sortOrder: i })));
  await logActivity(tx, ctx, { action: existing ? "update" : "create", entityType: "stock_transfer", entityId: row.id, summary: `${existing ? "Updated" : "Drafted"} ${row.number}: ${plural(v.lines.length)} from ${from.name} to ${to.name}` });
  return row;
}

/** The goods leave: stock goes down at the source, and the destination is told. All or nothing. */
export async function sendTransfer(tx: Tx, ctx: TransferActor, id: string): Promise<{ number: string }> {
  const g = ctx.garage.id;
  await assertTracked(tx, g);
  const t = await lockTransfer(tx, ctx, id);
  expectStatus(t, "draft");
  // Branches, lines and GSTINs may have changed since the draft was saved.
  const { from, to } = await checkRoute(tx, ctx, t.fromBranchId, t.toBranchId);
  const lines = await linesOf(tx, g, t.id);
  for (const { line, name } of lines) {
    try {
      await adjustStock(tx, { garageId: g, branchId: from.id, partId: line.partId, userId: ctx.user.id }, { quantity: `-${fromMilli(toMilli(line.quantity))}`, reason: "transfer_out", refType: "stock_transfer", refId: t.id, note: `${t.number} to ${to.name}` });
    } catch (err) {
      if (err instanceof StockError) throw new TransferError(`${name}: ${err.message}`);
      throw err;
    }
  }
  // What they cost goes with them.
  const out = await tx
    .select({ partId: stockMovement.partId, value: sql<string | null>`case when bool_or(${stockMovement.value} is null) then null else -sum(${stockMovement.value}) end` })
    .from(stockMovement)
    .where(and(eq(stockMovement.garageId, g), eq(stockMovement.refType, "stock_transfer"), eq(stockMovement.refId, t.id)))
    .groupBy(stockMovement.partId);
  for (const o of out) {
    if (o.value !== null) await tx.update(stockTransferLine).set({ value: Number(o.value) }).where(and(eq(stockTransferLine.transferId, t.id), eq(stockTransferLine.garageId, g), eq(stockTransferLine.partId, o.partId)));
  }
  await tx.update(stockTransfer).set({ status: "sent", sentBy: ctx.user.id, sentAt: sql`now()` }).where(and(eq(stockTransfer.id, t.id), eq(stockTransfer.garageId, g)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "stock_transfer", entityId: t.id, summary: `Sent ${t.number}: ${plural(lines.length)} from ${from.name} to ${to.name}`, before: { status: "draft" }, after: { status: "sent" } });
  await notify(tx, ctx, { event: "stock_updated", module: "inventory", branchId: to.id, title: `${t.number} is on its way`, body: `${plural(lines.length)} from ${from.name}. Receive them when they arrive.`, entityType: "stock_transfer", entityId: t.id });
  return { number: t.number };
}

const COLUMN = { receive: "received", bring_back: "returned", write_off: "writtenOff" } as const;
const DID = { receive: "Received", bring_back: "Brought back", write_off: "Wrote off" } as const;

/**
 * Settle goods on the road, in full or in part. The transfer completes once nothing is left. Goods
 * that arrive, or come back, go first to job cards waiting for them, as with any receipt.
 */
export async function settleTransfer(tx: Tx, ctx: TransferActor, id: string, v: SettleValues): Promise<{ number: string; status: TransferStatus; left: number }> {
  const g = ctx.garage.id;
  const t = await lockTransfer(tx, ctx, id);
  expectStatus(t, "sent");
  const at = v.kind === "receive" ? t.toBranchId : t.fromBranchId;
  if (!worksAt(ctx, at)) throw new TransferError(v.kind === "receive" ? "Only the receiving branch can receive this transfer." : "Only the sending branch can bring back or write off what didn't arrive.");
  // Stock counting was turned off with goods on the road: they still have to be settled, but no stock moves.
  const lines = await linesOf(tx, g, t.id);
  const wanted = new Map<string, number>();
  for (const l of v.lines) {
    const own = lines.find((x) => x.line.id === l.lineId);
    if (!own) throw new TransferError(`A part here isn't on ${t.number}.`);
    if (wanted.has(l.lineId)) throw new TransferError(`${own.name} appears twice.`);
    const q = toMilli(l.quantity);
    const left = inTransit(own.line);
    if (q > left) throw new TransferError(left > 0 ? `Only ${fromMilli(left)} of ${own.name} is still on the way.` : `None of ${own.name} is still on the way.`);
    wanted.set(l.lineId, q);
  }
  const moving = lines.filter((x) => (wanted.get(x.line.id) ?? 0) > 0);
  if (moving.length === 0) throw new TransferError("Enter a quantity for at least one part.");

  const intoStock = v.kind !== "write_off";
  const waiting = intoStock ? await lockSheetsWaitingFor(tx, g, at, moving.map((x) => x.line.partId)) : null;
  for (const { line } of moving) {
    const q = wanted.get(line.id)!;
    if (intoStock) {
      await adjustStock(
        tx,
        { garageId: g, branchId: at, partId: line.partId, userId: ctx.user.id },
        { quantity: fromMilli(q), reason: "transfer_in", totalCost: share(line, q), refType: "stock_transfer", refId: t.id, note: v.kind === "receive" ? t.number : `${t.number} brought back` },
      );
    }
    const col = COLUMN[v.kind];
    await tx.update(stockTransferLine).set({ [col]: fromMilli(toMilli(line[col]) + q) }).where(and(eq(stockTransferLine.id, line.id), eq(stockTransferLine.garageId, g)));
  }
  if (waiting) await fillWaitingSheets(tx, ctx, waiting, `${t.number} ${v.kind === "receive" ? "arrived" : "came back"}`);

  const left = lines.reduce((n, x) => n + (inTransit(x.line) - (wanted.get(x.line.id) ?? 0) > 0 ? 1 : 0), 0);
  const status: TransferStatus = left === 0 ? "completed" : "sent";
  const reason = v.kind === "write_off" ? [t.writeOffReason, v.reason].filter(Boolean).join("; ") : t.writeOffReason;
  await tx.update(stockTransfer).set({ status, writeOffReason: reason, closedAt: left === 0 ? sql`now()` : null }).where(and(eq(stockTransfer.id, t.id), eq(stockTransfer.garageId, g)));
  const what = moving.length === 1 ? `${fromMilli(wanted.get(moving[0]!.line.id)!)} × ${moving[0]!.name}` : plural(moving.length);
  const rest = left ? `; ${plural(left)} still on the way` : "";
  await logActivity(tx, ctx, {
    action: "status_change",
    entityType: "stock_transfer",
    entityId: t.id,
    summary: `${DID[v.kind]} ${what} on ${t.number}${rest}${v.reason ? `: ${v.reason}` : ""}`,
    after: { status, kind: v.kind, lines: moving.map((x) => ({ partId: x.line.partId, quantity: fromMilli(wanted.get(x.line.id)!) })) },
  });
  if (v.kind === "receive") {
    await notify(tx, ctx, { event: "stock_updated", module: "inventory", branchId: t.fromBranchId, severity: left ? "warning" : "info", title: left ? `${t.number} arrived short` : `${t.number} arrived`, body: `${what} received${rest}`, entityType: "stock_transfer", entityId: t.id });
  }
  return { number: t.number, status, left };
}

/**
 * What this part of a line cost: the share up to here less the share already settled, so that the
 * parts always add up to exactly what was sent.
 */
function share(line: typeof stockTransferLine.$inferSelect, milli: number): number | null {
  if (line.value === null) return null;
  const sent = toMilli(line.quantity);
  const before = sent - inTransit(line);
  const upTo = (m: number) => Number((BigInt(line.value!) * BigInt(m) * BigInt(2) + BigInt(sent)) / (BigInt(sent) * BigInt(2)));
  return upTo(before + milli) - upTo(before);
}

/** Drop a draft. Once goods have left, they are brought back or written off instead. */
export async function cancelTransfer(tx: Tx, ctx: TransferActor, id: string): Promise<{ number: string }> {
  const t = await lockTransfer(tx, ctx, id);
  expectStatus(t, "draft");
  if (!worksAt(ctx, t.fromBranchId)) throw new TransferError("Only the sending branch can cancel this transfer.");
  await tx.update(stockTransfer).set({ status: "cancelled", closedAt: sql`now()` }).where(and(eq(stockTransfer.id, t.id), eq(stockTransfer.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "stock_transfer", entityId: t.id, summary: `Cancelled ${t.number}`, before: { status: "draft" }, after: { status: "cancelled" } });
  return { number: t.number };
}
