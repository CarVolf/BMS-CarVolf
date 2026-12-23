"use server";

import { db } from "../../../server/db";
import { assertCan, ForbiddenError } from "../../../server/auth/session";
import { StockError } from "../../../server/inventory/stock";
import { branchAllows, can } from "@bms-carvolf/authorization/access";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import type { Right } from "@bms-carvolf/config/modules";
import { batchOf } from "../batches/fields";
import { purchaseOrderSchema, receiveSchema, type PurchaseOrderInput, type PurchaseOrderValues, type ReceiveInput } from "./schemas";
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  placePurchaseOrder,
  PurchaseOrderError,
  receivePurchaseOrder,
  updateDraftPurchaseOrder,
  type PurchaseOrderDraftInput,
} from "./service";

/*
 * Thin wrappers: assertCan first, Zod, then one transaction in the service (which also
 * writes the activity log). Business rule violations come back as a message.
 */

async function guard(right: Right) {
  try {
    return { ctx: await assertCan("inventory", right) };
  } catch (err) {
    if (err instanceof ForbiddenError) return { error: { ok: false as const, message: err.message } };
    throw err;
  }
}

function known(err: unknown): ActionResult<never> {
  if (err instanceof PurchaseOrderError || err instanceof StockError) return { ok: false, message: err.message };
  throw err;
}

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function toDraft(v: PurchaseOrderValues): PurchaseOrderDraftInput {
  return {
    supplierId: v.supplierId,
    branchId: v.branchId,
    expectedDate: v.expectedDate ?? null,
    paymentTermsDays: v.paymentTermsDays ?? null,
    notes: v.notes ?? null,
    // The form sends blank costs as null: they stay blank for the supplier to fill.
    lines: v.lines.map((l) => ({ partId: l.partId, quantity: l.quantity, unitCost: l.unitCost, taxRate: l.taxRate })),
  };
}

export async function savePurchaseOrder(id: string | null, input: PurchaseOrderInput): Promise<ActionResult<{ id: string; number: string }>> {
  // New POs need "create"; editing a draft and placing an order need "edit".
  const g = await guard(id ? "edit" : "create");
  if (g.error) return g.error;
  const { ctx } = g;
  if (input?.intent === "place" && !can(ctx.access, "inventory", "edit")) return { ok: false, message: "You don't have permission to place orders. Save it as a draft." };
  if (id && !isUuid(id)) return { ok: false, message: "This purchase order no longer exists." };
  const parsed = purchaseOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  // Only a branch this person works at (a list scoped to their branches; the id comes from the form).
  if (!ctx.branches.some((b) => b.id === v.branchId && branchAllows(b, "inventory"))) {
    return { ok: false, message: "Check the highlighted fields.", fieldErrors: { branchId: ["Choose one of your branches that keeps stock."] } };
  }
  const place = v.intent === "place";
  try {
    const po = await db.transaction((tx) =>
      id ? updateDraftPurchaseOrder(tx, ctx, id, toDraft(v), place) : createPurchaseOrder(tx, ctx, toDraft(v), place ? "pending" : "draft"),
    );
    return { ok: true, data: po, message: place ? `${po.number} placed.` : `${po.number} saved as a draft.` };
  } catch (err) {
    return known(err);
  }
}

export async function placeOrder(id: string): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return { ok: false, message: "This purchase order no longer exists." };
  try {
    const r = await db.transaction((tx) => placePurchaseOrder(tx, g.ctx, id));
    return { ok: true, data: undefined, message: `${r.number} placed.` };
  } catch (err) {
    return known(err);
  }
}

export async function receiveItems(id: string, input: ReceiveInput): Promise<ActionResult> {
  const g = await guard("edit");
  if (g.error) return g.error;
  if (!isUuid(id)) return { ok: false, message: "This purchase order no longer exists." };
  const parsed = receiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted quantities.", fieldErrors: fieldErrorsFrom(parsed.error) };
  try {
    const r = await db.transaction((tx) =>
      receivePurchaseOrder(
        tx,
        g.ctx,
        id,
        parsed.data.lines.map((l) => ({ lineId: l.lineId, quantity: l.quantity, unitCost: l.unitCost, batch: batchOf(l) })),
      ),
    );
    const base = r.status === "received" ? `${r.number} received in full.` : `Receipt recorded on ${r.number}.`;
    const held = r.reservedForJobs ? ` ${r.reservedForJobs} pending ${r.reservedForJobs === 1 ? "part" : "parts"} now reserved for job cards.` : "";
    return { ok: true, data: undefined, message: base + held };
  } catch (err) {
    return known(err);
  }
}

export async function cancelOrder(id: string): Promise<ActionResult> {
  const g = await guard("delete");
  if (g.error) return g.error;
  if (!isUuid(id)) return { ok: false, message: "This purchase order no longer exists." };
  try {
    const r = await db.transaction((tx) => cancelPurchaseOrder(tx, g.ctx, id));
    return { ok: true, data: undefined, message: `${r.number} cancelled.` };
  } catch (err) {
    return known(err);
  }
}
