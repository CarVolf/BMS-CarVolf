"use server";

import { and, eq, gt, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { notify } from "../../notifications/notify";
import { z } from "zod";
import { db } from "../../../server/db";
import { garagePartBrand, garagePartCategory, part, workOrder, workOrderLine, partBrandMaster, partCategoryMaster, partCompatibility, stockLevel } from "@bms-carvolf/database/schema";
import type { Tx } from "../../../server/db/types";
import { logActivity } from "../../../server/audit";
import { assertCan, ForbiddenError, type GarageContext } from "../../../server/auth/session";
import { StockError, adjustStock, erasePartStock, isStockTracked, setBinLocation } from "../../../server/inventory/stock";
import { getInventorySettings } from "../../settings/settings-store";
import { removePartsFromPurchaseOrders } from "../purchase-orders/service";
import { fillWaitingSheets, lockSheetsWaitingFor } from "../../job-sheets/service";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { formatQty, fromMilli, toMilli } from "../../../lib/quantity";
import { adjustStockSchema, BULK_DELETE_LIMIT, CUSTOM_BRAND, partSchema, partToInput, STOCK_REASON_LABELS, type AdjustStockInput, type PartInput, type PartValues } from "./schemas";
import { getVehicleMaster } from "../../master/vehicle-master";
import { partNumberPrefix, partNumberPrefixFor, suggestPartNumber, type PartNumberSource } from "./stock-helpers";
import { matchingPartIds, partNumbersWithPrefix, STOCK_FILTERS } from "./queries";
import { isUuid, GONE_RESULT } from "../../../lib/validation";

function forbidden(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

const DUPLICATE_NUMBER: ActionResult<never> = {
  ok: false,
  message: "Part number already exists.",
  fieldErrors: { partNumber: ["Part number already exists. Search for it instead, or use another number."] },
};

function isUniqueViolation(err: unknown) {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

async function numberTaken(garageId: string, partNumber: string, excludeId?: string) {
  const rows = await db
    .select({ id: part.id })
    .from(part)
    .where(and(eq(part.garageId, garageId), isNull(part.deletedAt), sql`upper(${part.partNumber}) = ${partNumber.toUpperCase()}`))
    .limit(2);
  return rows.some((r) => r.id !== excludeId);
}

/**
 * Resolve a picked category / brand into the stored ids and name snapshot. An id is looked up in
 * the shared CarVolf list first, then in this garage's own list (never another garage's).
 * Unknown ids are dropped.
 */
async function toRow(garageId: string, v: PartValues) {
  const catId = v.categoryId || undefined;
  const brandPick = v.brandId && v.brandId !== CUSTOM_BRAND ? v.brandId : undefined;
  const [[sharedCat], [ownCat], [sharedBrand], [ownBrand]] = await Promise.all([
    catId ? db.select({ id: partCategoryMaster.id, name: partCategoryMaster.name }).from(partCategoryMaster).where(eq(partCategoryMaster.id, catId)) : [],
    catId
      ? db
          .select({ id: garagePartCategory.id, name: garagePartCategory.name })
          .from(garagePartCategory)
          .where(and(eq(garagePartCategory.id, catId), eq(garagePartCategory.garageId, garageId)))
      : [],
    brandPick ? db.select({ id: partBrandMaster.id, name: partBrandMaster.name }).from(partBrandMaster).where(eq(partBrandMaster.id, brandPick)) : [],
    brandPick
      ? db
          .select({ id: garagePartBrand.id, name: garagePartBrand.name })
          .from(garagePartBrand)
          .where(and(eq(garagePartBrand.id, brandPick), eq(garagePartBrand.garageId, garageId)))
      : [],
  ]);
  const cat = sharedCat ?? ownCat;
  const brand = sharedBrand ?? ownBrand;
  return {
    name: v.name,
    partNumber: v.partNumber,
    type: v.type,
    categoryId: sharedCat?.id ?? null,
    garageCategoryId: sharedCat ? null : (ownCat?.id ?? null),
    category: cat?.name ?? null,
    brandId: sharedBrand?.id ?? null,
    garageBrandId: sharedBrand ? null : (ownBrand?.id ?? null),
    brand: brand?.name ?? (v.brandId === CUSTOM_BRAND ? (v.brandCustom ?? null) : null),
    description: v.description ?? null,
    unit: v.unit,
    hsnCode: v.hsnCode ?? null,
    taxRate: v.taxRate,
    purchasePrice: v.purchasePrice ?? null,
    sellingPrice: v.sellingPrice,
    mrp: v.mrp ?? null,
    reorderLevel: v.reorderLevel ?? null,
    maxLevel: v.maxLevel ?? null,
    isUniversal: v.isUniversal,
  };
}

async function writeCompatibility(tx: Tx, partId: string, v: PartValues) {
  await tx.delete(partCompatibility).where(eq(partCompatibility.partId, partId));
  const ids = v.isUniversal ? [] : [...new Set(v.modelIds)];
  if (ids.length) await tx.insert(partCompatibility).values(ids.map((vehicleModelId) => ({ partId, vehicleModelId })));
}

/**
 * Rack/shelf for the active branch, written through the stock service like every stock_level change.
 */
async function writeLocation(tx: Tx, ctx: GarageContext, partId: string, v: PartValues) {
  await setBinLocation(tx, { garageId: ctx.garage.id, branchId: ctx.branch.id, partId }, { rack: v.rack ?? null, shelf: v.shelf ?? null });
}

/** Make and model names of the first compatible model, for the part number; none for a universal part. */
async function carFor(v: Pick<PartValues, "isUniversal" | "modelIds">): Promise<{ make: string | null; model: string | null }> {
  const firstId = v.isUniversal ? undefined : v.modelIds[0];
  if (!firstId) return { make: null, model: null };
  const vehicles = await getVehicleMaster();
  const model = vehicles.models.find((m) => m.id === firstId);
  if (!model) return { make: null, model: null };
  return { make: vehicles.makes.find((m) => m.id === model.makeId)?.name ?? null, model: model.name };
}

/**
 * Next free number for a new part left without one: a prefix from the part name, brand, car make and
 * model, then the next running number (BPF-BOS-MS-SWI-004). Archived parts' numbers count too, so a
 * number is never given out twice. The lock stops two saves at once picking the same number.
 */
async function nextPartNumber(tx: Tx, garageId: string, source: PartNumberSource, categoryName: string | null) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`part-number:${garageId}`}))`);
  const prefix = partNumberPrefixFor(source) || partNumberPrefix(categoryName);
  const rows = await tx
    .select({ n: part.partNumber })
    .from(part)
    .where(and(eq(part.garageId, garageId), sql`${part.partNumber} ilike ${`${prefix.replace(/[%_\\]/g, "\\$&")}-%`}`));
  return suggestPartNumber(prefix, rows.map((r) => r.n));
}

function invalid(error: Parameters<typeof fieldErrorsFrom>[0]): ActionResult<never> {
  return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(error) };
}

export async function createPart(input: PartInput): Promise<ActionResult<{ id: string }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "create");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = partSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  if (v.partNumber && (await numberTaken(ctx.garage.id, v.partNumber))) return DUPLICATE_NUMBER;
  const [row, car] = await Promise.all([toRow(ctx.garage.id, v), v.partNumber ? { make: null, model: null } : carFor(v)]);

  try {
    const created = await db.transaction(async (tx) => {
      const partNumber = v.partNumber || (await nextPartNumber(tx, ctx.garage.id, { name: v.name, brand: row.brand, ...car }, row.category));
      const [p] = await tx.insert(part).values({ garageId: ctx.garage.id, ...row, partNumber }).returning({ id: part.id, partNumber: part.partNumber });
      await writeCompatibility(tx, p!.id, v);
      await writeLocation(tx, ctx, p!.id, v);
      if (v.openingStock && toMilli(v.openingStock) > 0) {
        await adjustStock(
          tx,
          { garageId: ctx.garage.id, branchId: ctx.branch.id, partId: p!.id, userId: ctx.user.id },
          { quantity: v.openingStock, reason: "opening", unitCost: v.purchasePrice ?? null },
        );
      }
      await logActivity(tx, ctx, {
        action: "create",
        entityType: "part",
        entityId: p!.id,
        summary: `Added part ${v.name} (${partNumber})${v.openingStock ? ` with ${formatQty(v.openingStock, v.unit)} opening stock` : ""}`,
      });
      return p!;
    });
    return { ok: true, data: { id: created.id }, message: v.partNumber ? `${v.name} added.` : `${v.name} added as ${created.partNumber}.` };
  } catch (err) {
    if (isUniqueViolation(err)) return DUPLICATE_NUMBER;
    if (err instanceof StockError) return { ok: false, message: err.message };
    throw err;
  }
}

export async function updatePart(id: string, input: PartInput): Promise<ActionResult<{ id: string }>> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("inventory", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = partSchema.safeParse({ ...input, openingStock: "" });
  if (!parsed.success) return invalid(parsed.error);

  const [before] = await db
    .select()
    .from(part)
    .where(and(eq(part.id, id), eq(part.garageId, ctx.garage.id), isNull(part.deletedAt)));
  if (!before) return { ok: false, message: "This part no longer exists." };
  // A cleared number keeps the one the part has: documents already show it.
  const v = { ...parsed.data, partNumber: parsed.data.partNumber || before.partNumber };
  if (v.partNumber !== before.partNumber && (await numberTaken(ctx.garage.id, v.partNumber, id))) return DUPLICATE_NUMBER;
  const next = await toRow(ctx.garage.id, v);

  try {
    await db.transaction(async (tx) => {
      await tx.update(part).set(next).where(and(eq(part.id, id), eq(part.garageId, ctx.garage.id)));
      await writeCompatibility(tx, id, v);
      await writeLocation(tx, ctx, id, v);
      const changed = Object.fromEntries(
        Object.entries(next).filter(([k, val]) => JSON.stringify(val) !== JSON.stringify(before[k as keyof typeof before])),
      );
      const prev = Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before]]));
      await logActivity(tx, ctx, { action: "update", entityType: "part", entityId: id, summary: `Updated ${v.name} (${v.partNumber})`, before: prev, after: changed });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return DUPLICATE_NUMBER;
    throw err;
  }
  return { ok: true, data: { id }, message: "Part updated." };
}

type DeleteOutcome = { deleted: { id: string; name: string; partNumber: string }[]; kept: number };

/**
 * Delete parts outright: the part, its stock ledger and levels in every branch, its lines on
 * purchase orders (whose totals are recomputed), its vehicle fits and service links. Estimate,
 * job card and invoice lines keep their own description and lose only the link. A part still to
 * be issued on an open job card (reserved, or waiting for stock) stays: that job card needs it.
 */
async function deletePartsIn(tx: Tx, ctx: GarageContext, ids: string[]): Promise<DeleteOutcome> {
  // Lock the levels so a reservation can't land between the check and the delete.
  const reserved = await tx
    .select({ partId: stockLevel.partId })
    .from(stockLevel)
    .where(and(inArray(stockLevel.partId, ids), eq(stockLevel.garageId, ctx.garage.id), gt(stockLevel.reserved, "0")))
    .for("update");
  // Lines not yet issued on job cards still in the workshop, reserved or waiting for stock.
  const onJobCards = await tx
    .select({ partId: workOrderLine.partId })
    .from(workOrderLine)
    .innerJoin(workOrder, eq(workOrder.id, workOrderLine.workOrderId))
    .where(
      and(
        inArray(workOrderLine.partId, ids),
        eq(workOrder.garageId, ctx.garage.id),
        notInArray(workOrder.status, ["completed", "delivered", "cancelled"]),
        ne(workOrderLine.availability, "issued"),
      ),
    );
  const blocked = new Set([...reserved, ...onJobCards].map((r) => r.partId).filter((id): id is string => id != null));
  const wanted = ids.filter((id) => !blocked.has(id));
  if (wanted.length === 0) return { deleted: [], kept: blocked.size };
  const rows = await tx
    .select()
    .from(part)
    .where(and(inArray(part.id, wanted), eq(part.garageId, ctx.garage.id)))
    .for("update");
  const partIds = rows.map((r) => r.id);
  if (partIds.length === 0) return { deleted: [], kept: blocked.size };
  const ledger = await erasePartStock(tx, ctx.garage.id, partIds);
  const pos = await removePartsFromPurchaseOrders(tx, ctx.garage.id, partIds);
  await tx.delete(part).where(and(inArray(part.id, partIds), eq(part.garageId, ctx.garage.id)));
  for (const row of rows) {
    await logActivity(tx, ctx, {
      action: "delete",
      entityType: "part",
      entityId: row.id,
      summary: `Deleted part ${row.name} (${row.partNumber}) with its stock ledger and purchase order lines`,
      // The whole row, so a part deleted by mistake can be added again by hand.
      before: row,
    });
  }
  if (ledger || pos.length) {
    await logActivity(tx, ctx, {
      action: "delete",
      entityType: "part",
      summary: `Deleting ${rows.length === 1 ? "1 part" : `${rows.length} parts`} removed ${ledger} stock ledger ${ledger === 1 ? "entry" : "entries"} and changed ${pos.length} purchase ${pos.length === 1 ? "order" : "orders"}`,
    });
  }
  return { deleted: rows.map((r) => ({ id: r.id, name: r.name, partNumber: r.partNumber })), kept: blocked.size };
}

/** Delete one part outright (see deletePartsIn). Blocked while any branch holds stock reserved for a job card. */
export async function deletePart(id: string): Promise<ActionResult> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("inventory", "delete");
  } catch (err) {
    return forbidden(err);
  }
  const result = await db.transaction((tx) => deletePartsIn(tx, ctx, [id]));
  if (result.kept) return { ok: false, message: "This part is on open job cards. Issue it or remove it from those job cards first." };
  const row = result.deleted[0];
  if (!row) return { ok: false, message: "This part no longer exists." };
  return { ok: true, data: undefined, message: `${row.name} deleted.` };
}

const bulkDeleteSchema = z.union([
  z.object({ ids: z.array(z.uuid()).min(1, "Select at least one part.").max(BULK_DELETE_LIMIT, `Delete at most ${BULK_DELETE_LIMIT.toLocaleString("en-IN")} parts at a time.`) }),
  // "Select all": every part matching the list's search and filters, re-read on the server.
  z.object({
    matching: z.object({
      q: z.string().max(200).optional(),
      category: z.string().max(200).optional(),
      brand: z.string().max(200).optional(),
      make: z.string().max(60).optional(),
      model: z.string().max(60).optional(),
      stock: z.string().max(40).optional(),
    }),
  }),
]);
export type BulkDeleteInput = z.input<typeof bulkDeleteSchema>;

/** Delete many parts outright, with the same rule as one; the result says how many stayed. */
export async function deleteParts(input: BulkDeleteInput): Promise<ActionResult<{ deleted: number; kept: number }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "delete");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = bulkDeleteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Select the parts to delete." };
  let ids: string[];
  if ("ids" in parsed.data) ids = [...new Set(parsed.data.ids)];
  else {
    // Read the filters exactly as the list page does, so "all matching" is the list the user saw.
    const { q, category, brand, make, model, stock } = parsed.data.matching;
    const filters = {
      category: category || undefined,
      brand: brand || undefined,
      make: make || undefined,
      model: make ? model || undefined : undefined,
      stock: (STOCK_FILTERS as readonly string[]).includes(stock ?? "") ? stock : undefined,
      untracked: !(await getInventorySettings(ctx.garage.id)).trackQuantity,
    };
    ids = await matchingPartIds(ctx.garage.id, ctx.branch.id, q?.slice(0, 100), filters, BULK_DELETE_LIMIT + 1);
    if (ids.length > BULK_DELETE_LIMIT) return { ok: false, message: `More than ${BULK_DELETE_LIMIT.toLocaleString("en-IN")} parts match. Narrow the filters and delete in batches.` };
  }
  if (ids.length === 0) return { ok: false, message: "No parts to delete. Refresh the list." };

  const result = await db.transaction((tx) => deletePartsIn(tx, ctx, ids));
  const plural = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "part" : "parts"}`;
  const keptNote = result.kept ? ` ${plural(result.kept)} not deleted: they are on open job cards. Issue them or remove them from those job cards first.` : "";
  const deleted = result.deleted.length;
  if (deleted === 0) return { ok: false, message: result.kept ? `Nothing deleted.${keptNote}` : "These parts are already deleted. Refresh the list." };
  return { ok: true, data: { deleted, kept: result.kept }, message: `Deleted ${plural(deleted)}.${keptNote}` };
}

export async function adjustPartStock(input: AdjustStockInput): Promise<ActionResult<{ onHand: string; available: string }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = adjustStockSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;

  const [p] = await db
    .select({ name: part.name, partNumber: part.partNumber, unit: part.unit })
    .from(part)
    .where(and(eq(part.id, v.partId), eq(part.garageId, ctx.garage.id), isNull(part.deletedAt)));
  if (!p) return { ok: false, message: "This part no longer exists.", fieldErrors: { partId: ["Pick another part."] } };

  if (!(await getInventorySettings(ctx.garage.id)).trackQuantity) {
    return { ok: false, message: "This garage doesn't count stock. Mark the part In Stock or Out of Stock instead, or turn on Track Inventory in Inventory → Parts Catalogue." };
  }

  const milli = toMilli(v.quantity);
  const signed = fromMilli(v.direction === "remove" ? -milli : milli);
  try {
    const level = await db.transaction(async (tx) => {
      // Stock added: job cards waiting on this part get it, locked before the stock row.
      const waiting = v.direction === "add" ? await lockSheetsWaitingFor(tx, ctx.garage.id, ctx.branch.id, [v.partId]) : [];
      const l = await adjustStock(
        tx,
        { garageId: ctx.garage.id, branchId: ctx.branch.id, partId: v.partId, userId: ctx.user.id },
        { quantity: signed, reason: v.reason, note: v.note },
      );
      await fillWaitingSheets(tx, ctx, waiting, `${formatQty(v.quantity, p.unit)} of ${p.name} was added to stock`);
      await logActivity(tx, ctx, {
        action: "update",
        entityType: "part",
        entityId: v.partId,
        summary: `${v.direction === "add" ? "Added" : "Removed"} ${formatQty(v.quantity, p.unit)} of ${p.name} (${STOCK_REASON_LABELS[v.reason]}) at ${ctx.branch.name}`,
        after: { quantity: signed, reason: v.reason, onHand: l.onHand },
      });
      await notify(tx, ctx, {
        event: "stock_updated",
        module: "inventory",
        branchId: ctx.branch.id,
        title: `Stock ${v.direction === "add" ? "added" : "removed"}: ${p.name}`,
        body: `${v.direction === "add" ? "+" : "−"}${formatQty(v.quantity, p.unit)} (${STOCK_REASON_LABELS[v.reason]}) · ${formatQty(l.onHand, p.unit)} on hand at ${ctx.branch.name}`,
        entityType: "part",
        entityId: v.partId,
      });
      return l;
    });
    return {
      ok: true,
      data: { onHand: level.onHand, available: level.available },
      message: `${p.name}: ${formatQty(level.onHand, p.unit)} on hand.`,
    };
  } catch (err) {
    if (err instanceof StockError) return { ok: false, message: err.message };
    throw err;
  }
}

const suggestionSchema = z.object({
  name: z.string().max(160).nullish(),
  brand: z.string().max(80).nullish(),
  make: z.string().max(80).nullish(),
  model: z.string().max(80).nullish(),
});

/** Next free part number from the part name, brand, car make and model, e.g. "BPF-BOS-MS-SWI-004". Empty when none are given. */
export async function suggestPartNumberFor(source: PartNumberSource): Promise<ActionResult<{ partNumber: string }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "create");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = suggestionSchema.safeParse(source);
  if (!parsed.success) return { ok: false, message: "Check the part name, brand and model." };
  const prefix = partNumberPrefixFor(parsed.data);
  if (!prefix) return { ok: true, data: { partNumber: "" } };
  const existing = await partNumbersWithPrefix(ctx.garage.id, prefix);
  return { ok: true, data: { partNumber: suggestPartNumber(prefix, existing) } };
}

/** Drawer values for editing a part from the catalogue list. */
export async function loadPartForEdit(id: string): Promise<ActionResult<PartInput>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "edit");
  } catch (err) {
    return forbidden(err);
  }
  if (!z.uuid().safeParse(id).success) return { ok: false, message: "This part no longer exists." };
  const [p] = await db
    .select()
    .from(part)
    .where(and(eq(part.id, id), eq(part.garageId, ctx.garage.id), isNull(part.deletedAt)));
  if (!p) return { ok: false, message: "This part no longer exists." };
  const [models, [location]] = await Promise.all([
    db.select({ id: partCompatibility.vehicleModelId }).from(partCompatibility).where(eq(partCompatibility.partId, id)),
    db
      .select({ rack: stockLevel.rack, shelf: stockLevel.shelf })
      .from(stockLevel)
      .where(and(eq(stockLevel.partId, id), eq(stockLevel.branchId, ctx.branch.id), eq(stockLevel.garageId, ctx.garage.id))),
  ]);
  return { ok: true, data: partToInput(p, models.map((m) => m.id), location ?? null) };
}

const availabilitySchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(BULK_DELETE_LIMIT), available: z.boolean() });

/**
 * In Stock / Out of Stock by hand, for garages that don't count stock (Track Inventory, set per garage by a CarVolf Super Admin,
 * Track Inventory off). Garages that count stock get this from their quantities.
 */
export async function setPartAvailability(input: { ids: string[]; available: boolean }): Promise<ActionResult<{ changed: number }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "edit");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = availabilitySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Pick at least one part." };
  const { ids, available } = parsed.data;
  const label = available ? "In Stock" : "Out of Stock";
  const changed = await db.transaction(async (tx) => {
    if (await isStockTracked(tx, ctx.garage.id)) return null;
    const rows = await tx
      .update(part)
      .set({ isAvailable: available, updatedAt: sql`now()` })
      .where(and(eq(part.garageId, ctx.garage.id), inArray(part.id, ids), isNull(part.deletedAt), ne(part.isAvailable, available)))
      .returning({ id: part.id, name: part.name });
    for (const r of rows) {
      await logActivity(tx, ctx, { action: "update", entityType: "part", entityId: r.id, summary: `Marked ${r.name} ${label}`, before: { isAvailable: !available }, after: { isAvailable: available } });
    }
    return rows.length;
  });
  if (changed === null) return { ok: false, message: "This garage counts stock, so In Stock comes from the quantity. Adjust the stock instead." };
  if (changed === 0) return { ok: true, data: { changed }, message: `Already ${label}.` };
  return { ok: true, data: { changed }, message: changed === 1 ? `Marked ${label}.` : `Marked ${changed} parts ${label}.` };
}
