"use server";

import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "../../../server/db";
import { purchaseOrder, stockMovement, supplier, supplierBill, supplierReturn } from "@bms-carvolf/database/schema";
import { logActivity } from "../../../server/audit";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { can } from "@bms-carvolf/authorization/access";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import type { Tx } from "../../../server/db/types";
import { bankDetailsFrom, maskBankDetails, supplierSchema, type BankDetails, type SupplierInput, type SupplierValues } from "./schemas";
import { isUuid, GONE_RESULT } from "../../../lib/validation";

const OPEN_PO_STATUSES = ["draft", "pending", "partially_received"] as const;

function forbidden(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

class DuplicateName extends Error {}

function toRow(v: SupplierValues) {
  return {
    name: v.name,
    type: v.type ?? null,
    gstin: v.gstin ?? null,
    pan: v.pan ?? null,
    contactPerson: v.contactPerson ?? null,
    phone: v.phone,
    email: v.email ?? null,
    address: v.address ?? null,
    paymentTermsDays: v.paymentTermsDays ?? null,
    creditLimit: v.creditLimit ?? null,
    isDefault: v.isDefault,
    isActive: v.isActive,
  };
}

/** Audit entries never carry a full account number. */
function auditSafe<T extends Record<string, unknown>>(row: T): T {
  return "bankDetails" in row ? { ...row, bankDetails: maskBankDetails(row.bankDetails as BankDetails | null) } : row;
}

/**
 * Names are unique per garage (case-insensitive, live suppliers). There's no DB index for it,
 * so a per-garage advisory lock serialises the check-then-write.
 */
async function assertUniqueName(tx: Tx, garageId: string, name: string, excludeId?: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`supplier:${garageId}`}))`);
  const [clash] = await tx
    .select({ id: supplier.id })
    .from(supplier)
    .where(
      and(
        eq(supplier.garageId, garageId),
        isNull(supplier.deletedAt),
        sql`lower(${supplier.name}) = lower(${name})`,
        excludeId ? ne(supplier.id, excludeId) : undefined,
      ),
    )
    .limit(1);
  if (clash) throw new DuplicateName();
}

async function clearOtherDefaults(tx: Tx, garageId: string, keepId: string) {
  await tx
    .update(supplier)
    .set({ isDefault: false })
    .where(and(eq(supplier.garageId, garageId), eq(supplier.isDefault, true), ne(supplier.id, keepId)));
}

const NAME_TAKEN: ActionResult<never> = {
  ok: false,
  message: "A supplier with this name already exists.",
  fieldErrors: { name: ["A supplier with this name already exists. Search for it instead."] },
};

export async function createSupplier(input: SupplierInput): Promise<ActionResult<{ id: string }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "create");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = supplierSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  // Bank details need the settings right; without it they're dropped, not rejected.
  const bankDetails = can(ctx.access, "inventory", "settings") ? bankDetailsFrom(v) : null;
  const g = ctx.garage.id;

  try {
    const id = await db.transaction(async (tx) => {
      await assertUniqueName(tx, g, v.name);
      const [row] = await tx
        .insert(supplier)
        .values({ garageId: g, ...toRow(v), bankDetails })
        .returning({ id: supplier.id });
      if (v.isDefault) await clearOtherDefaults(tx, g, row!.id);
      await logActivity(tx, ctx, { action: "create", entityType: "supplier", entityId: row!.id, summary: `Added supplier ${v.name}` });
      return row!.id;
    });
    return { ok: true, data: { id }, message: `${v.name} added.` };
  } catch (err) {
    if (err instanceof DuplicateName) return NAME_TAKEN;
    throw err;
  }
}

export async function updateSupplier(id: string, input: SupplierInput): Promise<ActionResult<{ id: string }>> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("inventory", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = supplierSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;
  const canBank = can(ctx.access, "inventory", "settings");

  try {
    const done = await db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(supplier)
        .where(and(eq(supplier.id, id), eq(supplier.garageId, g), isNull(supplier.deletedAt)))
        .for("update");
      if (!before) return false;
      await assertUniqueName(tx, g, v.name, id);
      // Without the settings right the stored bank details are kept as they are.
      const next = { ...toRow(v), bankDetails: canBank ? bankDetailsFrom(v) : before.bankDetails };
      await tx.update(supplier).set(next).where(and(eq(supplier.id, id), eq(supplier.garageId, g)));
      if (v.isDefault) await clearOtherDefaults(tx, g, id);
      const changed = Object.fromEntries(
        Object.entries(next).filter(([k, val]) => JSON.stringify(val ?? null) !== JSON.stringify(before[k as keyof typeof before] ?? null)),
      );
      const prev = Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before]]));
      await logActivity(tx, ctx, {
        action: "update",
        entityType: "supplier",
        entityId: id,
        summary: `Updated supplier ${v.name}`,
        before: auditSafe(prev),
        after: auditSafe(changed),
      });
      return true;
    });
    if (!done) return { ok: false, message: "This supplier no longer exists." };
    return { ok: true, data: { id }, message: "Supplier updated." };
  } catch (err) {
    if (err instanceof DuplicateName) return NAME_TAKEN;
    throw err;
  }
}

/**
 * Delete a supplier. Refused while it has open purchase orders. A supplier with no history is
 * removed outright; one with past purchase orders or Part In receipts leaves every list and
 * picker but stays on record, so those documents still name it.
 */
export async function deleteSupplier(id: string): Promise<ActionResult> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("inventory", "delete");
  } catch (err) {
    return forbidden(err);
  }
  const g = ctx.garage.id;
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ name: supplier.name })
      .from(supplier)
      .where(and(eq(supplier.id, id), eq(supplier.garageId, g), isNull(supplier.deletedAt)))
      .for("update");
    if (!row) return { ok: false as const, message: "This supplier no longer exists." };
    const [open] = await tx
      .select({ id: purchaseOrder.id })
      .from(purchaseOrder)
      .where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.supplierId, id), inArray(purchaseOrder.status, [...OPEN_PO_STATUSES])))
      .limit(1);
    if (open) return { ok: false as const, message: "This supplier has open purchase orders. Receive or cancel them first." };
    const [unpaid] = await tx
      .select({ id: supplierBill.id })
      .from(supplierBill)
      .where(and(eq(supplierBill.garageId, g), eq(supplierBill.supplierId, id), eq(supplierBill.status, "posted"), sql`${supplierBill.amountPaid} + ${supplierBill.amountCredited} < ${supplierBill.total}`))
      .limit(1);
    if (unpaid) return { ok: false as const, message: "This supplier has unpaid bills. Pay or void them first." };
    const [anyBill] = await tx
      .select({ id: supplierBill.id })
      .from(supplierBill)
      .where(and(eq(supplierBill.garageId, g), eq(supplierBill.supplierId, id)))
      .limit(1);
    const [anyPo] = await tx
      .select({ id: purchaseOrder.id })
      .from(purchaseOrder)
      .where(and(eq(purchaseOrder.garageId, g), eq(purchaseOrder.supplierId, id)))
      .limit(1);
    const [anyReceipt] = await tx
      .select({ id: stockMovement.id })
      .from(stockMovement)
      .where(and(eq(stockMovement.garageId, g), eq(stockMovement.refType, "supplier"), eq(stockMovement.refId, id)))
      .limit(1);
    // A return outlives its order when a Super Admin erases that.
    const [anyReturn] = await tx
      .select({ id: supplierReturn.id })
      .from(supplierReturn)
      .where(and(eq(supplierReturn.garageId, g), eq(supplierReturn.supplierId, id)))
      .limit(1);
    if (anyPo || anyReceipt || anyReturn || anyBill) {
      await tx.update(supplier).set({ deletedAt: new Date(), isDefault: false }).where(and(eq(supplier.id, id), eq(supplier.garageId, g)));
    } else {
      await tx.delete(supplier).where(and(eq(supplier.id, id), eq(supplier.garageId, g)));
    }
    await logActivity(tx, ctx, { action: "delete", entityType: "supplier", entityId: id, summary: `Deleted supplier ${row.name}` });
    return { ok: true as const, name: row.name };
  });
  if (!result.ok) return result;
  return { ok: true, data: undefined, message: `${result.name} deleted.` };
}
