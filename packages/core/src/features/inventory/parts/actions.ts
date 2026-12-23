"use server";

import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { notify } from "../../notifications/notify";
import { z } from "zod";
import { db } from "../../../server/db";
import { garagePartBrand, garagePartCategory, part, workOrder, workOrderLine, partBrandMaster, partCategoryMaster, partCompatibility, stockLevel } from "@bms-carvolf/database/schema";
import type { Tx } from "../../../server/db/types";
import { logActivity } from "../../../server/audit";
import { assertCan, ForbiddenError, type GarageContext } from "../../../server/auth/session";
import { StockError, adjustStock, isStockTracked, lockParts, setBinLocation, setBatchTracking } from "../../../server/inventory/stock";
import { getInventorySettings } from "../../settings/settings-store";
import { fillWaitingSheets, lockSheetsWaitingFor } from "../../job-sheets/service";
import { fieldErrorsFrom, type ActionResult } from "../../../lib/action";
import { formatQty, fromMilli, toMilli } from "../../../lib/quantity";
import { adjustStockSchema, BULK_DELETE_LIMIT, CUSTOM_BRAND, partSchema, partToInput, STOCK_REASON_LABELS, type AdjustStockInput, type PartInput, type PartValues } from "./schemas";
import { getVehicleMaster } from "../../master/vehicle-master";
import { nameWithModels, vehicleModelLabels } from "../../../server/inventory/model-labels";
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
 * Unknown ids are dropped. The name gets the compatible models: "Oil Filter - (Volkswagen Polo, Volkswagen Vento)".
 */
async function toRow(garageId: string, v: PartValues) {
  const catId = v.categoryId || undefined;
  const brandPick = v.brandId && v.brandId !== CUSTOM_BRAND ? v.brandId : undefined;
  const [labels, [sharedCat], [ownCat], [sharedBrand], [ownBrand]] = await Promise.all([
    vehicleModelLabels(),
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
    name: nameWithModels(v.name, v.isUniversal, v.modelIds, labels),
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
      if (v.trackBatches) await setBatchTracking(tx, { garageId: ctx.garage.id, partId: p!.id }, true);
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
        summary: `Added part ${row.name} (${partNumber})${v.openingStock ? ` with ${formatQty(v.openingStock, v.unit)} opening stock` : ""}`,
      });
      return p!;
    });
    return { ok: true, data: { id: created.id }, message: v.partNumber ? `${row.name} added.` : `${row.name} added as ${created.partNumber}.` };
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
      const batches = v.trackBatches !== undefined && v.trackBatches !== before.trackBatches;
      if (batches) await setBatchTracking(tx, { garageId: ctx.garage.id, partId: id }, v.trackBatches!);
      const changed = Object.fromEntries(
        Object.entries(next).filter(([k, val]) => JSON.stringify(val) !== JSON.stringify(before[k as keyof typeof before])),
      );
      const prev = Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof before]]));
      await logActivity(tx, ctx, { action: "update", entityType: "part", entityId: id, summary: `Updated ${next.name} (${v.partNumber})${batches ? `; ${v.trackBatches ? "started" : "stopped"} keeping batches` : ""}`, before: prev, after: changed });
    });
  } catch (err) {
    if (isUniqueViolation(err)) return DUPLICATE_NUMBER;
    if (err instanceof StockError) return { ok: false, message: err.message };
    throw err;
  }
  return { ok: true, data: { id }, message: "Part updated." };
}

type PartRef = { id: string; name: string; partNumber: string };
type PartRecord = typeof part.$inferSelect;
/** What Delete would do to each part. `stocked`: an archived part still has stock on hand in some branch. */
type RemovalPlan = {
  archive: (PartRef & { stocked: boolean; row: PartRecord })[];
  remove: (PartRef & { row: PartRecord })[];
  kept: PartRef[];
};

/**
 * A part has history once anything points at it: a stock movement, stock on hand, a purchase order
 * line, or a line on an estimate, job card or invoice. Untracked garages write no stock movements,
 * so documents count too. Outer columns are written out ("part"."id"): this runs in a single-table
 * select, where Drizzle would drop the table name.
 */
const hasHistorySql = sql<boolean>`(
  exists (select 1 from "stock_movement" m where m."part_id" = "part"."id" and m."garage_id" = "part"."garage_id")
  or exists (select 1 from "stock_level" l where l."part_id" = "part"."id" and l."on_hand" <> 0)
  or exists (select 1 from "purchase_order_line" pl where pl."part_id" = "part"."id")
  or exists (select 1 from "stock_count_line" cl where cl."part_id" = "part"."id")
  or exists (select 1 from "supplier_bill_line" bl where bl."part_id" = "part"."id")
  or exists (select 1 from "supplier_return_line" rl where rl."part_id" = "part"."id")
  or exists (select 1 from "stock_transfer_line" tl where tl."part_id" = "part"."id")
  or exists (select 1 from "estimate_line" el where el."part_id" = "part"."id")
  or exists (select 1 from "work_order_line" wl where wl."part_id" = "part"."id")
  or exists (select 1 from "invoice_line" il where il."part_id" = "part"."id")
)`;
const stockedSql = sql<boolean>`exists (select 1 from "stock_level" l where l."part_id" = "part"."id" and l."on_hand" > 0)`;

/**
 * Sort live parts into archive (they have history), delete (they never moved) and kept: a part
 * still to be issued on an open job card (reserved, or waiting for stock) stays, since that job
 * card needs it. With `lock`, the stock levels and part rows are locked first, so a reservation or
 * a new ledger row can't land between the check and the change. Order: the parts in id order, then
 * their stock by branch and part id. Everything that uses parts takes them in that order too, lightly
 * (`lockParts`), so a delete waits for work under way, or that work for the delete.
 */
async function planRemoval(tx: Tx, garageId: string, ids: string[], lock: boolean): Promise<RemovalPlan> {
  const mine = and(inArray(part.id, ids), eq(part.garageId, garageId), isNull(part.deletedAt));
  if (lock) {
    await tx.select({ id: part.id }).from(part).where(mine).orderBy(asc(part.id)).for("update");
    await tx
      .select({ partId: stockLevel.partId })
      .from(stockLevel)
      .where(and(inArray(stockLevel.partId, ids), eq(stockLevel.garageId, garageId)))
      .orderBy(asc(stockLevel.branchId), asc(stockLevel.partId))
      .for("update");
  }
  const reserved = await tx
    .select({ partId: stockLevel.partId })
    .from(stockLevel)
    .where(and(inArray(stockLevel.partId, ids), eq(stockLevel.garageId, garageId), gt(stockLevel.reserved, "0")));
  // Lines not yet issued on job cards still in the workshop, reserved or waiting for stock.
  const onJobCards = await tx
    .select({ partId: workOrderLine.partId })
    .from(workOrderLine)
    .innerJoin(workOrder, eq(workOrder.id, workOrderLine.workOrderId))
    .where(
      and(
        inArray(workOrderLine.partId, ids),
        eq(workOrder.garageId, garageId),
        notInArray(workOrder.status, ["completed", "delivered", "cancelled"]),
        ne(workOrderLine.availability, "issued"),
      ),
    );
  const blocked = new Set([...reserved, ...onJobCards].map((r) => r.partId).filter((id): id is string => id != null));
  const rows = await tx
    .select({ row: part, hasHistory: hasHistorySql, stocked: stockedSql })
    .from(part)
    .where(mine)
    .orderBy(asc(part.name), asc(part.id));
  const plan: RemovalPlan = { archive: [], remove: [], kept: [] };
  for (const { row, hasHistory, stocked } of rows) {
    const ref = { id: row.id, name: row.name, partNumber: row.partNumber };
    if (blocked.has(row.id)) plan.kept.push(ref);
    else if (hasHistory) plan.archive.push({ ...ref, stocked, row });
    else plan.remove.push({ ...ref, row });
  }
  return plan;
}

type RemovalOutcome = { archived: PartRef[]; deleted: PartRef[]; kept: number };
const refOnly = ({ id, name, partNumber }: PartRef): PartRef => ({ id, name, partNumber });

/**
 * Delete parts from the catalogue. A part with history is archived: hidden from the catalogue and
 * every picker, with its stock ledger, purchase order lines and document links kept, and
 * restorable. A part that never moved is deleted outright; its vehicle fits, empty stock rows and
 * service links go by cascade. Each part gets its own activity entry in the same transaction.
 */
async function removePartsIn(tx: Tx, ctx: GarageContext, ids: string[]): Promise<RemovalOutcome> {
  const g = ctx.garage.id;
  const plan = await planRemoval(tx, g, ids, true);
  if (plan.archive.length) {
    await tx
      .update(part)
      .set({ deletedAt: sql`now()`, isActive: false, updatedAt: sql`now()` })
      .where(and(inArray(part.id, plan.archive.map((p) => p.id)), eq(part.garageId, g)));
    for (const p of plan.archive) {
      await logActivity(tx, ctx, {
        action: "archive",
        entityType: "part",
        entityId: p.id,
        summary: `Archived part ${p.name} (${p.partNumber}); its stock ledger and purchase orders are kept`,
        before: { deletedAt: null, isActive: p.row.isActive },
        after: { archived: true, isActive: false },
      });
    }
  }
  if (plan.remove.length) {
    await tx.delete(part).where(and(inArray(part.id, plan.remove.map((p) => p.id)), eq(part.garageId, g)));
    for (const p of plan.remove) {
      await logActivity(tx, ctx, {
        action: "delete",
        entityType: "part",
        entityId: p.id,
        summary: `Deleted part ${p.name} (${p.partNumber}); it had no stock movements, purchase orders or documents`,
        // The whole row, so a part deleted by mistake can be added again by hand.
        before: p.row,
      });
    }
  }
  return { archived: plan.archive.map(refOnly), deleted: plan.remove.map(refOnly), kept: plan.kept.length };
}

/** The part was used meanwhile: a foreign key now points at it (23503, or 23001 on newer Postgres for ON DELETE RESTRICT), or Postgres broke a deadlock (40P01). */
function lostRace(err: unknown) {
  const e = err as { code?: string; cause?: { code?: string } };
  return [e?.code, e?.cause?.code].some((c) => c === "23503" || c === "23001" || c === "40P01");
}

/** A stock movement or document line landed on a part between the check and the delete. Nothing changed. */
const RACED: ActionResult<never> = { ok: false, message: "A part was just used on a document or stock movement. Nothing was deleted. Refresh and try again." };

async function runRemoval(ctx: GarageContext, ids: string[]): Promise<RemovalOutcome | null> {
  try {
    return await db.transaction((tx) => removePartsIn(tx, ctx, ids));
  } catch (err) {
    if (lostRace(err)) return null;
    throw err;
  }
}

/** Delete one part: archived if it has history, deleted outright if it never moved (see removePartsIn). */
export async function deletePart(id: string): Promise<ActionResult<{ archived: boolean }>> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertCan("inventory", "delete");
  } catch (err) {
    return forbidden(err);
  }
  const result = await runRemoval(ctx, [id]);
  if (!result) return RACED;
  if (result.kept) return { ok: false, message: "This part is on open job cards. Issue it or remove it from those job cards first." };
  const archived = result.archived[0];
  if (archived) return { ok: true, data: { archived: true }, message: `${archived.name} archived. Its stock ledger and purchase orders are kept; restore it from Archived.` };
  const deleted = result.deleted[0];
  if (!deleted) return { ok: false, message: "This part no longer exists." };
  return { ok: true, data: { archived: false }, message: `${deleted.name} deleted.` };
}

const matchingSchema = z.object({
  q: z.string().max(200).optional(),
  category: z.string().max(200).optional(),
  brand: z.string().max(200).optional(),
  make: z.string().max(60).optional(),
  model: z.string().max(60).optional(),
  stock: z.string().max(40).optional(),
});
const bulkDeleteSchema = z.union([
  z.object({ ids: z.array(z.uuid()).min(1, "Select at least one part.").max(BULK_DELETE_LIMIT, `Delete at most ${BULK_DELETE_LIMIT.toLocaleString("en-IN")} parts at a time.`) }),
  // "Select all": every part matching the list's search and filters, re-read on the server.
  z.object({ matching: matchingSchema }),
]);
export type BulkDeleteInput = z.input<typeof bulkDeleteSchema>;

/** The part ids a bulk delete covers, read exactly as the list page reads its filters, so "all matching" is the list the user saw. */
async function idsToRemove(ctx: GarageContext, input: BulkDeleteInput): Promise<ActionResult<string[]>> {
  const parsed = bulkDeleteSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Select the parts to delete." };
  if ("ids" in parsed.data) return { ok: true, data: [...new Set(parsed.data.ids)] };
  const { q, category, brand, make, model, stock } = parsed.data.matching;
  const filters = {
    category: category || undefined,
    brand: brand || undefined,
    make: make || undefined,
    model: make ? model || undefined : undefined,
    stock: (STOCK_FILTERS as readonly string[]).includes(stock ?? "") ? stock : undefined,
    untracked: !(await getInventorySettings(ctx.garage.id)).trackQuantity,
  };
  const ids = await matchingPartIds(ctx.garage.id, ctx.branch.id, q?.slice(0, 100), filters, BULK_DELETE_LIMIT + 1);
  if (ids.length > BULK_DELETE_LIMIT) return { ok: false, message: `More than ${BULK_DELETE_LIMIT.toLocaleString("en-IN")} parts match. Narrow the filters and delete in batches.` };
  return { ok: true, data: ids };
}

const plural = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "part" : "parts"}`;

/** At most this many names per group go to the confirm dialog; the counts are always exact. */
const PREVIEW_NAMES = 8;
export type RemovalGroup = { count: number; names: PartRef[] };
export type RemovalPreview = { archive: RemovalGroup & { stocked: number }; remove: RemovalGroup; kept: RemovalGroup };

/**
 * What Delete would do to these parts, for the confirm dialog: which are archived, which deleted,
 * which kept. Read without locks; deleteParts decides again inside its transaction.
 */
export async function previewPartRemoval(input: BulkDeleteInput): Promise<ActionResult<RemovalPreview>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "delete");
  } catch (err) {
    return forbidden(err);
  }
  const ids = await idsToRemove(ctx, input);
  if (!ids.ok) return ids;
  if (ids.data.length === 0) return { ok: false, message: "No parts to delete. Refresh the list." };
  const plan = await db.transaction((tx) => planRemoval(tx, ctx.garage.id, ids.data, false));
  const group = (list: PartRef[]): RemovalGroup => ({ count: list.length, names: list.slice(0, PREVIEW_NAMES).map(refOnly) });
  return {
    ok: true,
    data: { archive: { ...group(plan.archive), stocked: plan.archive.filter((p) => p.stocked).length }, remove: group(plan.remove), kept: group(plan.kept) },
  };
}

/**
 * Delete many parts with the same rule as one: parts with history are archived, parts that never
 * moved are deleted. `deleted` counts every part that left the catalogue (archived included, as
 * API clients read it); `archived` is the part of it that can be restored.
 */
export async function deleteParts(input: BulkDeleteInput): Promise<ActionResult<{ deleted: number; archived: number; kept: number }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "delete");
  } catch (err) {
    return forbidden(err);
  }
  const ids = await idsToRemove(ctx, input);
  if (!ids.ok) return ids;
  if (ids.data.length === 0) return { ok: false, message: "No parts to delete. Refresh the list." };

  const result = await runRemoval(ctx, ids.data);
  if (!result) return RACED;
  const one = result.kept === 1;
  const keptNote = result.kept ? ` ${plural(result.kept)} kept: ${one ? "it is" : "they are"} on open job cards. Issue ${one ? "it" : "them"} or remove ${one ? "it" : "them"} from those job cards first.` : "";
  const archived = result.archived.length;
  const deleted = result.deleted.length;
  if (archived + deleted === 0) return { ok: false, message: result.kept ? `Nothing deleted.${keptNote}` : "These parts are already deleted. Refresh the list." };
  const done = [archived ? `Archived ${plural(archived)}` : "", deleted ? `${archived ? "deleted" : "Deleted"} ${plural(deleted)}` : ""].filter(Boolean).join(" and ");
  return { ok: true, data: { deleted: archived + deleted, archived, kept: result.kept }, message: `${done}.${keptNote}` };
}

const restoreSchema = z.object({ ids: z.array(z.uuid()).min(1, "Select at least one part.").max(BULK_DELETE_LIMIT) });

/**
 * Bring archived parts back into the catalogue. Needs Inventory D, the right that archived them.
 * A part whose number (or CarVolf item) another live part now uses stays archived: the catalogue
 * holds one live part per number.
 */
export async function restoreParts(input: { ids: string[] }): Promise<ActionResult<{ restored: number; blocked: number }>> {
  let ctx;
  try {
    ctx = await assertCan("inventory", "delete");
  } catch (err) {
    return forbidden(err);
  }
  const parsed = restoreSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Select the parts to restore." };
  const g = ctx.garage.id;
  try {
    const result = await db.transaction(async (tx) => {
      // Same lock as a new part's number, so an auto-numbered part can't take the number mid-restore.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`part-number:${g}`}))`);
      const rows = await tx
        .select({ id: part.id, name: part.name, partNumber: part.partNumber, inventoryMasterId: part.inventoryMasterId })
        .from(part)
        .where(and(eq(part.garageId, g), inArray(part.id, [...new Set(parsed.data.ids)]), isNotNull(part.deletedAt)))
        .orderBy(asc(part.id))
        .for("update");
      if (rows.length === 0) return { restored: [] as PartRef[], blocked: [] as PartRef[] };
      const live = await tx
        .select({ partNumber: part.partNumber, inventoryMasterId: part.inventoryMasterId })
        .from(part)
        .where(
          and(
            eq(part.garageId, g),
            isNull(part.deletedAt),
            or(
              inArray(sql`upper(${part.partNumber})`, rows.map((r) => r.partNumber.toUpperCase())),
              inArray(part.inventoryMasterId, rows.map((r) => r.inventoryMasterId).filter((m): m is string => m != null)),
            ),
          ),
        );
      const takenNumbers = new Set(live.map((l) => l.partNumber.toUpperCase()));
      const takenMasters = new Set(live.map((l) => l.inventoryMasterId).filter(Boolean));
      const seen = new Set<string>();
      const restored: PartRef[] = [];
      const blocked: PartRef[] = [];
      for (const r of rows) {
        const n = r.partNumber.toUpperCase();
        // Two archived parts with one number: the first comes back, the other stays.
        if (takenNumbers.has(n) || seen.has(n) || (r.inventoryMasterId && takenMasters.has(r.inventoryMasterId))) blocked.push(refOnly(r));
        else {
          seen.add(n);
          if (r.inventoryMasterId) takenMasters.add(r.inventoryMasterId);
          restored.push(refOnly(r));
        }
      }
      if (restored.length) {
        await tx
          .update(part)
          .set({ deletedAt: null, isActive: true, updatedAt: sql`now()` })
          .where(and(eq(part.garageId, g), inArray(part.id, restored.map((r) => r.id))));
        for (const r of restored) {
          await logActivity(tx, ctx, { action: "restore", entityType: "part", entityId: r.id, summary: `Restored part ${r.name} (${r.partNumber})`, before: { archived: true }, after: { archived: false } });
        }
      }
      return { restored, blocked };
    });
    const blockedNote = result.blocked.length
      ? ` ${result.blocked.length === 1 ? `${result.blocked[0]!.partNumber} stays archived: another part now uses that part number.` : `${plural(result.blocked.length)} stay archived: other parts now use their part numbers.`} Change those parts' numbers first.`
      : "";
    if (result.restored.length === 0) return { ok: false, message: result.blocked.length ? `Nothing restored.${blockedNote}` : "These parts are no longer archived. Refresh the list." };
    const first = result.restored[0]!;
    return {
      ok: true,
      data: { restored: result.restored.length, blocked: result.blocked.length },
      message: `${result.restored.length === 1 ? `${first.name} restored.` : `Restored ${plural(result.restored.length)}.`}${blockedNote}`,
    };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, message: "Another part now uses this part number. Change that part's number first, then restore." };
    throw err;
  }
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
    await lockParts(tx, ctx.garage.id, ids, "no key update");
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
