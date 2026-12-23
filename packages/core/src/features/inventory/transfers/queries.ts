import "server-only";
import { and, asc, count, desc, eq, exists, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { activityLog, branch, part, stockLevel, stockTransfer, stockTransferLine, user } from "@bms-carvolf/database/schema";
import { branchAllows } from "@bms-carvolf/authorization/access";
import { db } from "../../../server/db";
import { requireModule, type GarageContext } from "../../../server/auth/session";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { isUuid } from "../../../lib/validation";
import { getInventorySettings } from "../../settings/settings-store";
import { inTransit, TRANSFER_STATUSES, type TransferStatus } from "./schemas";
import { transferBranches } from "./service";

/* Branch transfer reads. A person sees the transfers their branches send or receive. */

const source = alias(branch, "transfer_from");
const target = alias(branch, "transfer_to");
const sender = alias(user, "transfer_sender");
const moving = sql`${stockTransferLine.quantity} - ${stockTransferLine.received} - ${stockTransferLine.returned} - ${stockTransferLine.writtenOff}`;

const mine = (ctx: GarageContext) => {
  const ids = ctx.branches.map((b) => b.id);
  return and(eq(stockTransfer.garageId, ctx.garage.id), or(inArray(stockTransfer.fromBranchId, ids), inArray(stockTransfer.toBranchId, ids)));
};
const worksAt = (ctx: GarageContext, id: string) => ctx.branches.some((b) => b.id === id && branchAllows(b, "inventory"));

/** Whether the garage can move stock between branches at all: it counts stock, at two or more of them. */
export async function transfersOn(ctx: GarageContext): Promise<boolean> {
  const [settings, branches] = await Promise.all([getInventorySettings(ctx.garage.id), transferBranches(db, ctx.garage.id)]);
  return settings.trackQuantity && branches.length > 1;
}

export type TransferRow = { id: string; number: string; date: string; from: string; to: string; items: number; open: number; status: TransferStatus; settled: boolean };

export async function listTransfers(params: ListParams, f: { status?: string } = {}): Promise<{ rows: TransferRow[]; total: number; arriving: number }> {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  const status = TRANSFER_STATUSES.find((s) => s === f.status);
  const term = params.q ? `%${params.q.replace(/[\\%_]/g, "\\$&")}%` : null;
  const where = and(
    mine(ctx),
    status ? eq(stockTransfer.status, status) : undefined,
    term
      ? or(
          ilike(stockTransfer.number, term),
          exists(
            db
              .select({ one: sql`1` })
              .from(stockTransferLine)
              .innerJoin(part, eq(part.id, stockTransferLine.partId))
              .where(and(eq(stockTransferLine.transferId, stockTransfer.id), eq(stockTransferLine.garageId, g), or(ilike(part.name, term), ilike(part.partNumber, term)))),
          ),
        )
      : undefined,
  );
  const lines = db
    .select({
      transferId: stockTransferLine.transferId,
      items: count().as("items"),
      open: sql<number>`(count(*) filter (where ${moving} > 0))::int`.as("open"),
      settled: sql<boolean>`bool_or(${moving} < ${stockTransferLine.quantity})`.as("settled"),
    })
    .from(stockTransferLine)
    .where(eq(stockTransferLine.garageId, g))
    .groupBy(stockTransferLine.transferId)
    .as("l");
  const [rows, [t], [arriving]] = await Promise.all([
    db
      .select({ id: stockTransfer.id, number: stockTransfer.number, date: sql<string>`coalesce(${stockTransfer.sentAt}, ${stockTransfer.createdAt})`, from: source.name, to: target.name, items: lines.items, open: lines.open, settled: lines.settled, status: stockTransfer.status })
      .from(stockTransfer)
      .innerJoin(source, eq(source.id, stockTransfer.fromBranchId))
      .innerJoin(target, eq(target.id, stockTransfer.toBranchId))
      .leftJoin(lines, eq(lines.transferId, stockTransfer.id))
      .where(where)
      .orderBy(desc(stockTransfer.createdAt), desc(stockTransfer.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(stockTransfer).where(where),
    db.select({ n: count() }).from(stockTransfer).where(and(eq(stockTransfer.garageId, g), eq(stockTransfer.toBranchId, ctx.branch.id), eq(stockTransfer.status, "sent"))),
  ]);
  return { rows: rows.map((r) => ({ ...r, date: new Date(r.date).toISOString(), items: r.items ?? 0, open: r.open ?? 0, settled: r.settled ?? false })), total: t!.n, arriving: arriving!.n };
}

export async function getTransfer(id: string) {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({ transfer: stockTransfer, from: { id: source.id, name: source.name }, to: { id: target.id, name: target.name }, sentBy: sender.name })
    .from(stockTransfer)
    .innerJoin(source, eq(source.id, stockTransfer.fromBranchId))
    .innerJoin(target, eq(target.id, stockTransfer.toBranchId))
    .leftJoin(sender, eq(sender.id, stockTransfer.sentBy))
    .where(and(eq(stockTransfer.id, id), mine(ctx)));
  if (!row) return null;
  const [lines, activity] = await Promise.all([
    db
      .select({
        id: stockTransferLine.id,
        partId: part.id,
        name: part.name,
        partNumber: part.partNumber,
        unit: part.unit,
        hsnCode: part.hsnCode,
        quantity: stockTransferLine.quantity,
        received: stockTransferLine.received,
        returned: stockTransferLine.returned,
        writtenOff: stockTransferLine.writtenOff,
      })
      .from(stockTransferLine)
      .innerJoin(part, eq(part.id, stockTransferLine.partId))
      .where(and(eq(stockTransferLine.transferId, id), eq(stockTransferLine.garageId, g)))
      .orderBy(asc(stockTransferLine.sortOrder)),
    db
      .select({ id: activityLog.id, summary: activityLog.summary, actor: activityLog.actorLabel, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.garageId, g), eq(activityLog.entityType, "stock_transfer"), eq(activityLog.entityId, id)))
      .orderBy(desc(activityLog.createdAt))
      .limit(50),
  ]);
  const own = { from: worksAt(ctx, row.from.id), to: worksAt(ctx, row.to.id) };
  return { ...row, own, activity, lines: lines.map((l) => ({ ...l, left: fromMilli(inTransit(l)) })) };
}

/** Branches and parts for the form, with what each of the person's branches has free to send. */
export async function transferFormOptions() {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  const all = await transferBranches(db, g);
  const from = all.filter((b) => worksAt(ctx, b.id));
  const [parts, levels] = await Promise.all([
    db
      .select({ id: part.id, name: part.name, partNumber: part.partNumber, category: part.category, unit: part.unit })
      .from(part)
      .where(and(eq(part.garageId, g), isNull(part.deletedAt)))
      .orderBy(asc(part.name)),
    from.length
      ? db
          .select({ partId: stockLevel.partId, branchId: stockLevel.branchId, free: sql<string>`${stockLevel.onHand} - ${stockLevel.reserved}` })
          .from(stockLevel)
          .where(and(eq(stockLevel.garageId, g), inArray(stockLevel.branchId, from.map((b) => b.id)), sql`${stockLevel.onHand} - ${stockLevel.reserved} > 0`))
      : [],
  ]);
  const available: Record<string, Record<string, string>> = {};
  for (const l of levels) (available[l.partId] ??= {})[l.branchId] = fromMilli(toMilli(l.free));
  return { from, to: all, defaultFrom: from.find((b) => b.id === ctx.branch.id)?.id ?? from[0]?.id ?? "", parts: parts.map((p) => ({ ...p, available: available[p.id] ?? {} })) };
}
export type TransferFormOptions = Awaited<ReturnType<typeof transferFormOptions>>;
