import "server-only";
import { BATCHES_ENABLED } from "@bms-carvolf/config/inventory";
import { branchAllows } from "@bms-carvolf/authorization/access";
import { fitOf, partFitIndex } from "../parts/fit-queries";
import { getInventorySettings } from "../../settings/settings-store";
import { and, asc, count, desc, eq, exists, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../../server/db";
import { activityLog, branch, city, part, purchaseOrder, purchaseOrderLine, state, stockLevel, stockMovement, supplier, supplierReturn } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { requireModule, type GarageContext } from "../../../server/auth/session";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { fromMilli } from "../../../lib/quantity";
import { returnedSoFar } from "../supplier-returns/service";
import { OPEN_STATUSES, PO_STATUSES, RECEIVABLE_STATUSES, type PoStatus } from "./schemas";

/** Whether to ask for a batch when this part arrives. */
const keepsBatches = () => (BATCHES_ENABLED ? sql<boolean>`${part.trackBatches}` : sql<boolean>`false`);

export const PO_SORT = ["number", "created", "expected", "total"] as const;

export type PoRow = {
  id: string;
  number: string;
  createdAt: string;
  supplierName: string;
  items: number;
  total: number;
  status: PoStatus;
  expectedDate: string | null;
};

export async function listPurchaseOrders(params: ListParams, filters: { status?: string; supplier?: string } = {}, scope?: GarageContext) {
  const ctx = scope ?? (await requireModule("inventory"));
  const g = ctx.garage.id;
  const q = params.q?.trim();
  const search = q
    ? or(
        ilike(purchaseOrder.number, `%${q}%`),
        ilike(supplier.name, `%${q}%`),
        exists(
          db
            .select({ one: sql`1` })
            .from(purchaseOrderLine)
            .innerJoin(part, eq(purchaseOrderLine.partId, part.id))
            .where(and(eq(purchaseOrderLine.purchaseOrderId, purchaseOrder.id), ilike(part.partNumber, `%${q}%`))),
        ),
      )
    : undefined;
  const status = filters.status && (PO_STATUSES as readonly string[]).includes(filters.status) ? eq(purchaseOrder.status, filters.status as PoStatus) : undefined;
  const sup = filters.supplier && /^[0-9a-f-]{36}$/i.test(filters.supplier) ? eq(purchaseOrder.supplierId, filters.supplier) : undefined;
  const where = and(eq(purchaseOrder.garageId, g), search as SQL | undefined, status, sup);

  const itemsSq = db
    .select({ poId: purchaseOrderLine.purchaseOrderId, n: count().as("n") })
    .from(purchaseOrderLine)
    .innerJoin(purchaseOrder, eq(purchaseOrderLine.purchaseOrderId, purchaseOrder.id))
    .where(eq(purchaseOrder.garageId, g))
    .groupBy(purchaseOrderLine.purchaseOrderId)
    .as("li");

  const sortCol =
    { number: purchaseOrder.number, created: purchaseOrder.createdAt, expected: purchaseOrder.expectedDate, total: purchaseOrder.total }[
      params.sort?.field ?? "created"
    ] ?? purchaseOrder.createdAt;
  const order = params.sort ? (params.sort.dir === "desc" ? desc(sortCol) : asc(sortCol)) : desc(purchaseOrder.createdAt);

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: purchaseOrder.id,
        number: purchaseOrder.number,
        createdAt: purchaseOrder.createdAt,
        supplierName: supplier.name,
        items: sql<number>`coalesce(${itemsSq.n}, 0)::int`,
        total: purchaseOrder.total,
        status: purchaseOrder.status,
        expectedDate: purchaseOrder.expectedDate,
      })
      .from(purchaseOrder)
      .innerJoin(supplier, eq(purchaseOrder.supplierId, supplier.id))
      .leftJoin(itemsSq, eq(itemsSq.poId, purchaseOrder.id))
      .where(where)
      .orderBy(order, desc(purchaseOrder.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ total: count() }).from(purchaseOrder).innerJoin(supplier, eq(purchaseOrder.supplierId, supplier.id)).where(where),
  ]);
  return { rows: rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() })) as PoRow[], total };
}

/** Open POs · Awaiting Receipt value (outstanding qty × cost incl. GST) · Received this month (IST) · Cancelled. */
export async function purchaseOrderStats() {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  const [[open], [awaiting], [receivedMonth], [cancelled]] = await Promise.all([
    db.select({ n: count() }).from(purchaseOrder).where(and(eq(purchaseOrder.garageId, g), inArray(purchaseOrder.status, [...OPEN_STATUSES]))),
    db
      .select({
        value: sql<string>`coalesce(sum(round((${purchaseOrderLine.quantityOrdered} - ${purchaseOrderLine.quantityReceived}) * coalesce(${purchaseOrderLine.unitCost}, 0) * (10000 + ${purchaseOrderLine.taxRate}) / 10000)), 0)::bigint`,
      })
      .from(purchaseOrderLine)
      .innerJoin(purchaseOrder, eq(purchaseOrderLine.purchaseOrderId, purchaseOrder.id))
      .where(and(eq(purchaseOrder.garageId, g), inArray(purchaseOrder.status, [...RECEIVABLE_STATUSES]))),
    db
      .select({ n: sql<number>`count(distinct ${purchaseOrderLine.purchaseOrderId})::int` })
      .from(stockMovement)
      .innerJoin(purchaseOrderLine, eq(stockMovement.refId, purchaseOrderLine.id))
      .where(
        and(
          eq(stockMovement.garageId, g),
          eq(stockMovement.refType, "purchase_order_line"),
          sql`${stockMovement.createdAt} >= (date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`,
        ),
      ),
    db.select({ n: count() }).from(purchaseOrder).where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.status, "cancelled"))),
  ]);
  return { open: open!.n, awaitingValue: Number(awaiting?.value ?? 0), receivedThisMonth: receivedMonth!.n, cancelled: cancelled!.n };
}

export async function supplierFilterOptions() {
  const ctx = await requireModule("inventory");
  return db
    .select({ value: supplier.id, label: supplier.name })
    .from(supplier)
    .where(liveInGarage(supplier, ctx.garage.id))
    .orderBy(asc(supplier.name));
}

export type PoFormOptions = Awaited<ReturnType<typeof purchaseOrderFormOptions>>;

/** Suppliers, branches and the part catalogue (with available stock per branch) for the PO form. */
export async function purchaseOrderFormOptions() {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  const branches = ctx.branches.filter((b) => branchAllows(b, "inventory"));
  const branchIds = branches.map((b) => b.id);
  const [suppliers, parts, levels, inventory, fits] = await Promise.all([
    db
      .select({ id: supplier.id, name: supplier.name, paymentTermsDays: supplier.paymentTermsDays, isDefault: supplier.isDefault, isActive: supplier.isActive })
      .from(supplier)
      .where(liveInGarage(supplier, g))
      .orderBy(asc(supplier.name)),
    db
      .select({
        id: part.id,
        partNumber: part.partNumber,
        name: part.name,
        category: part.category,
        brand: part.brand,
        unit: part.unit,
        taxRate: part.taxRate,
        purchasePrice: part.purchasePrice,
        reorderLevel: part.reorderLevel,
        maxLevel: part.maxLevel,
        isAvailable: part.isAvailable,
        isUniversal: part.isUniversal,
        keepsBatches: keepsBatches(),
      })
      .from(part)
      .where(and(eq(part.garageId, g), isNull(part.deletedAt), eq(part.isActive, true)))
      .orderBy(asc(part.name)),
    branchIds.length
      ? db
          .select({
            partId: stockLevel.partId,
            branchId: stockLevel.branchId,
            available: sql<string>`(${stockLevel.onHand} - ${stockLevel.reserved})::text`,
          })
          .from(stockLevel)
          .where(and(eq(stockLevel.garageId, g), inArray(stockLevel.branchId, branchIds)))
      : Promise.resolve([] as { partId: string; branchId: string; available: string }[]),
    getInventorySettings(g),
    partFitIndex(g),
  ]);
  // Garages that don't count stock: no per-branch quantities, and no reorder maths from them.
  const trackQuantity = inventory.trackQuantity;
  const available: Record<string, Record<string, string>> = {};
  if (trackQuantity) for (const l of levels) (available[l.partId] ??= {})[l.branchId] = l.available;
  return {
    suppliers,
    branches: branches.map((b) => ({ id: b.id, name: b.name })),
    defaultBranchId: ctx.branch.id,
    // fits: the cars each part fits, shown in the part pickers ("Maruti Suzuki Swift, Dzire").
    parts: parts.map(({ isUniversal, ...p }) => ({ ...p, keepsBatches: trackQuantity && p.keepsBatches, available: available[p.id] ?? {}, fits: fitOf(fits, { id: p.id, isUniversal }).fits })),
    trackQuantity,
  };
}

export async function getPurchaseOrder(id: string) {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db
    .select({
      po: purchaseOrder,
      // Never the bank details: this feeds the detail page and the printed PO.
      supplier: {
        id: supplier.id,
        name: supplier.name,
        gstin: supplier.gstin,
        contactPerson: supplier.contactPerson,
        phone: supplier.phone,
        email: supplier.email,
        address: supplier.address,
      },
      branch: {
        id: branch.id,
        name: branch.name,
        gstin: branch.gstin,
        addressLine1: branch.addressLine1,
        addressLine2: branch.addressLine2,
        pincode: branch.pincode,
        phone: branch.phone,
        email: branch.email,
      },
      branchCity: city.name, branchState: state.name })
    .from(purchaseOrder)
    .innerJoin(supplier, eq(purchaseOrder.supplierId, supplier.id))
    .innerJoin(branch, eq(purchaseOrder.branchId, branch.id))
    .leftJoin(city, eq(branch.cityId, city.id))
    .leftJoin(state, eq(branch.stateId, state.id))
    .where(and(eq(purchaseOrder.id, id), eq(purchaseOrder.garageId, g)));
  if (!row) return null;

  const [lines, activity, returns] = await Promise.all([
    db
      .select({
        id: purchaseOrderLine.id,
        partId: purchaseOrderLine.partId,
        partNumber: part.partNumber,
        partName: part.name,
        unit: part.unit,
        keepsBatches: keepsBatches(),
        hsnCode: part.hsnCode,
        quantityOrdered: purchaseOrderLine.quantityOrdered,
        quantityReceived: purchaseOrderLine.quantityReceived,
        unitCost: purchaseOrderLine.unitCost,
        taxRate: purchaseOrderLine.taxRate,
      })
      .from(purchaseOrderLine)
      .innerJoin(part, eq(purchaseOrderLine.partId, part.id))
      .where(eq(purchaseOrderLine.purchaseOrderId, id))
      .orderBy(asc(purchaseOrderLine.sortOrder), asc(purchaseOrderLine.id)),
    db
      .select({ id: activityLog.id, action: activityLog.action, summary: activityLog.summary, actor: activityLog.actorLabel, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.garageId, g), eq(activityLog.entityType, "purchase_order"), eq(activityLog.entityId, id)))
      .orderBy(desc(activityLog.createdAt))
      .limit(50),
    db
      .select({ id: supplierReturn.id, number: supplierReturn.number, cancelledAt: supplierReturn.cancelledAt })
      .from(supplierReturn)
      .where(and(eq(supplierReturn.garageId, g), eq(supplierReturn.purchaseOrderId, id)))
      .orderBy(asc(supplierReturn.createdAt)),
  ]);
  const back = await returnedSoFar(db, g, "purchaseOrderLineId", lines.map((l) => l.id));
  const { trackQuantity } = await getInventorySettings(g);

  return { ...row, lines: lines.map((l) => ({ ...l, quantityReturned: fromMilli(back.get(l.id) ?? 0) })), activity, returns, trackQuantity };
}

export type ReceivablePo = Awaited<ReturnType<typeof receivablePurchaseOrders>>[number];

/**
 * Stock In on the phone: purchase orders for the active branch that still have parts to receive,
 * newest first, each with its lines (ordered, received so far, cost).
 */
export async function receivablePurchaseOrders() {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  const pos = await db
    .select({ id: purchaseOrder.id, number: purchaseOrder.number, status: purchaseOrder.status, supplier: supplier.name, createdAt: purchaseOrder.createdAt })
    .from(purchaseOrder)
    .innerJoin(supplier, eq(purchaseOrder.supplierId, supplier.id))
    .where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.branchId, ctx.branch.id), inArray(purchaseOrder.status, [...RECEIVABLE_STATUSES])))
    .orderBy(desc(purchaseOrder.createdAt))
    .limit(50);
  if (!pos.length) return [];
  const lines = await db
    .select({
      id: purchaseOrderLine.id,
      purchaseOrderId: purchaseOrderLine.purchaseOrderId,
      partId: purchaseOrderLine.partId,
      partNumber: part.partNumber,
      partName: part.name,
      unit: part.unit,
      keepsBatches: keepsBatches(),
      quantityOrdered: purchaseOrderLine.quantityOrdered,
      quantityReceived: purchaseOrderLine.quantityReceived,
      unitCost: purchaseOrderLine.unitCost,
    })
    .from(purchaseOrderLine)
    .innerJoin(part, and(eq(purchaseOrderLine.partId, part.id), eq(part.garageId, g)))
    .where(inArray(purchaseOrderLine.purchaseOrderId, pos.map((p) => p.id)))
    .orderBy(asc(purchaseOrderLine.sortOrder), asc(purchaseOrderLine.id));
  return pos.map((p) => ({ ...p, lines: lines.filter((l) => l.purchaseOrderId === p.id) }));
}
