import "server-only";
import { and, asc, count, desc, eq, exists, ilike, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { branch, part, purchaseOrder, supplier, supplierReturn, supplierReturnLine, user } from "@bms-carvolf/database/schema";
import { db } from "../../../server/db";
import { requireModule } from "../../../server/auth/session";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { isUuid } from "../../../lib/validation";

/* Supplier return reads, limited to the branches the person can see. */

export type ReturnRow = { id: string; number: string; createdAt: string; supplierName: string; poNumber: string | null; reason: string; items: number; total: number; cancelled: boolean };

export async function listSupplierReturns(params: ListParams, f: { supplier?: string } = {}): Promise<{ rows: ReturnRow[]; total: number }> {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  const term = params.q ? `%${params.q.replace(/[\\%_]/g, "\\$&")}%` : null;
  const where = and(
    eq(supplierReturn.garageId, g),
    inArray(supplierReturn.branchId, ctx.branches.map((b) => b.id)),
    f.supplier && isUuid(f.supplier) ? eq(supplierReturn.supplierId, f.supplier) : undefined,
    term
      ? or(
          ilike(supplierReturn.number, term),
          ilike(supplier.name, term),
          ilike(purchaseOrder.number, term),
          exists(
            db
              .select({ one: sql`1` })
              .from(supplierReturnLine)
              .innerJoin(part, eq(part.id, supplierReturnLine.partId))
              .where(and(eq(supplierReturnLine.returnId, supplierReturn.id), eq(supplierReturnLine.garageId, g), or(ilike(part.name, term), ilike(part.partNumber, term)))),
          ),
        )
      : undefined,
  );
  const items = db.select({ returnId: supplierReturnLine.returnId, n: count().as("n") }).from(supplierReturnLine).where(eq(supplierReturnLine.garageId, g)).groupBy(supplierReturnLine.returnId).as("i");
  const [rows, [t]] = await Promise.all([
    db
      .select({
        id: supplierReturn.id,
        number: supplierReturn.number,
        createdAt: supplierReturn.createdAt,
        supplierName: supplier.name,
        poNumber: purchaseOrder.number,
        reason: supplierReturn.reason,
        items: items.n,
        total: supplierReturn.total,
        cancelledAt: supplierReturn.cancelledAt,
      })
      .from(supplierReturn)
      .innerJoin(supplier, eq(supplier.id, supplierReturn.supplierId))
      .leftJoin(purchaseOrder, eq(purchaseOrder.id, supplierReturn.purchaseOrderId))
      .leftJoin(items, eq(items.returnId, supplierReturn.id))
      .where(where)
      .orderBy(desc(supplierReturn.createdAt), desc(supplierReturn.id))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(supplierReturn).innerJoin(supplier, eq(supplier.id, supplierReturn.supplierId)).leftJoin(purchaseOrder, eq(purchaseOrder.id, supplierReturn.purchaseOrderId)).where(where),
  ]);
  return { rows: rows.map(({ cancelledAt, ...r }) => ({ ...r, createdAt: new Date(r.createdAt).toISOString(), items: r.items ?? 0, cancelled: cancelledAt !== null })), total: t!.n };
}

const canceller = alias(user, "return_canceller");

export async function getSupplierReturn(id: string) {
  const ctx = await requireModule("inventory");
  const g = ctx.garage.id;
  if (!isUuid(id)) return null;
  const [row] = await db
    .select({
      ret: supplierReturn,
      supplier: { id: supplier.id, name: supplier.name, gstin: supplier.gstin },
      branch: { id: branch.id, name: branch.name, gstin: branch.gstin },
      poNumber: purchaseOrder.number,
      by: user.name,
      cancelledBy: canceller.name,
    })
    .from(supplierReturn)
    .innerJoin(supplier, eq(supplier.id, supplierReturn.supplierId))
    .innerJoin(branch, eq(branch.id, supplierReturn.branchId))
    .leftJoin(purchaseOrder, eq(purchaseOrder.id, supplierReturn.purchaseOrderId))
    .leftJoin(user, eq(user.id, supplierReturn.createdBy))
    .leftJoin(canceller, eq(canceller.id, supplierReturn.cancelledBy))
    .where(and(eq(supplierReturn.id, id), eq(supplierReturn.garageId, g)));
  if (!row || !ctx.branches.some((b) => b.id === row.branch.id)) return null;
  const lines = await db
    .select({ id: supplierReturnLine.id, partId: part.id, name: part.name, partNumber: part.partNumber, unit: part.unit, quantity: supplierReturnLine.quantity, unitCost: supplierReturnLine.unitCost, taxRate: supplierReturnLine.taxRate })
    .from(supplierReturnLine)
    .innerJoin(part, eq(part.id, supplierReturnLine.partId))
    .where(and(eq(supplierReturnLine.returnId, id), eq(supplierReturnLine.garageId, g)))
    .orderBy(asc(supplierReturnLine.sortOrder));
  return { ...row, lines };
}
