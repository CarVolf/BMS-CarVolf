"use server";

import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { estimateLine, garage, garageService, garageServicePart, invoiceLine, part, workOrderLine } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { formatINR } from "@bms-carvolf/utils/format";
import { db } from "../../server/db";
import type { Tx } from "../../server/db/types";
import { logActivity } from "../../server/audit";
import { ForbiddenError } from "../../server/auth/session";
import { updateGarageTags } from "../../server/cache-tags";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { fromMilli, toMilli } from "../../lib/quantity";
import { GONE_RESULT, isUuid } from "../../lib/validation";
import { rupeesInputToPaise } from "../platform/masters/schemas";
import { assertManageServices } from "./guard";
import { garageServiceSchema, renameCategorySchema, type GarageServiceInput, type RenameCategoryInput } from "./schemas";
import { isOwnService } from "./scope";
import { CAR_SIZES, cleanSizePrices } from "./car-size";

const GONE = "This service no longer exists. Reload the page.";
const CATEGORY_GONE = "This category no longer exists. Reload the page.";

function forbidden(err: unknown): ActionResult<never> {
  if (err instanceof ForbiddenError) return { ok: false, message: err.message };
  throw err;
}

/** One change to a garage's services at a time, so two people can't add the same name at once. */
const lockGarage = (tx: Tx, garageId: string) => tx.select({ id: garage.id }).from(garage).where(eq(garage.id, garageId)).for("update");

/** A typed category that differs from one in use only by capitals is that category. */
async function categoryInUse(tx: Tx, garageId: string, name: string): Promise<string | null> {
  const [row] = await tx
    .select({ category: garageService.category })
    .from(garageService)
    .where(liveInGarage(garageService, garageId, isOwnService, sql`lower(${garageService.category}) = lower(${name})`))
    .limit(1);
  return row?.category ?? null;
}

type PartRow = { partId: string; quantity: string };
class PartGoneError extends Error {
  constructor(readonly index: number) {
    super("A part is no longer in your inventory. Choose again.");
  }
}

/** Make these the service's parts. Returns them named, or null when nothing changed. */
async function setParts(tx: Tx, garageId: string, userId: string, serviceId: string, rows: PartRow[]): Promise<{ before: PartRow[]; after: PartRow[]; label: string } | null> {
  const next = rows.map((r) => ({ partId: r.partId, quantity: fromMilli(toMilli(r.quantity)) }));
  const mine = and(eq(garageServicePart.garageId, garageId), eq(garageServicePart.garageServiceId, serviceId));
  const stored = await tx.select({ partId: garageServicePart.partId, quantity: garageServicePart.quantity }).from(garageServicePart).where(mine).orderBy(asc(garageServicePart.sortOrder));
  const before = stored.map((r) => ({ partId: r.partId, quantity: fromMilli(toMilli(r.quantity)) }));
  if (JSON.stringify(before) === JSON.stringify(next)) return null;
  const found = next.length
    ? await tx.select({ id: part.id, name: part.name }).from(part).where(liveInGarage(part, garageId, eq(part.isActive, true), inArray(part.id, next.map((r) => r.partId))))
    : [];
  const names = new Map(found.map((p) => [p.id, p.name]));
  const gone = next.findIndex((r) => !names.has(r.partId));
  if (gone !== -1) throw new PartGoneError(gone);
  await tx.delete(garageServicePart).where(mine);
  if (next.length) await tx.insert(garageServicePart).values(next.map((r, i) => ({ garageId, garageServiceId: serviceId, ...r, sortOrder: i, updatedBy: userId })));
  return { before, after: next, label: next.length ? `parts: ${next.map((r) => `${names.get(r.partId)} × ${r.quantity}`).join(", ")}` : "no parts" };
}

/** Add (no id) or edit one of the garage's services. Existing job cards, estimates and invoices keep their own lines. */
export async function saveGarageService(id: string | null, input: GarageServiceInput): Promise<ActionResult<{ id: string }>> {
  if (id !== null && !isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertManageServices();
  } catch (err) {
    return forbidden(err);
  }
  const parsed = garageServiceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const v = parsed.data;
  const g = ctx.garage.id;

  const save = async (tx: Tx): Promise<{ id: string } | { gone: true } | { taken: true }> => {
    await lockGarage(tx, g);
    const [before] = id ? await tx.select().from(garageService).where(liveInGarage(garageService, g, isOwnService, eq(garageService.id, id))) : [];
    if (id && !before) return { gone: true };
    const [dup] = await tx
      .select({ id: garageService.id })
      .from(garageService)
      .where(liveInGarage(garageService, g, isOwnService, sql`lower(${garageService.name}) = lower(${v.name})`, id ? ne(garageService.id, id) : undefined))
      .limit(1);
    if (dup) return { taken: true };

    const category = v.category ? ((await categoryInUse(tx, g, v.category)) ?? v.category) : null;
    const typed = v.sizePrices;
    const sizePrices = typed
      ? cleanSizePrices(Object.fromEntries(CAR_SIZES.flatMap((s) => (typed[s] ? [[s, rupeesInputToPaise(typed[s])]] : []))))
      : cleanSizePrices(before?.sizePrices);
    const values = { sizePrices, name: v.name, category, sacCode: v.sacCode, price: rupeesInputToPaise(v.price), priceIncludesTax: false, minutes: v.minutes, taxRate: v.taxRate, isActive: v.isActive };
    const summary = `${v.name} at ${formatINR(values.price / 100)}`;
    if (before) {
      const changed = Object.fromEntries(Object.entries(values).filter(([k, x]) => (k === "sizePrices" ? JSON.stringify(cleanSizePrices(before.sizePrices)) !== JSON.stringify(x) : before[k as keyof typeof values] !== x)));
      const parts = v.parts ? await setParts(tx, g, ctx.user.id, before.id, v.parts) : null;
      if (Object.keys(changed).length === 0 && !parts) return { id: before.id };
      await tx.update(garageService).set({ ...values, updatedAt: new Date() }).where(liveInGarage(garageService, g, isOwnService, eq(garageService.id, before.id)));
      await logActivity(tx, ctx, {
        action: "update",
        entityType: "garage_service",
        entityId: before.id,
        summary: `Updated service ${summary}${parts ? `; ${parts.label}` : ""}`,
        before: { ...Object.fromEntries(Object.keys(changed).map((k) => [k, before[k as keyof typeof values]])), ...(parts && { parts: parts.before }) },
        after: { ...changed, ...(parts && { parts: parts.after }) },
      });
      return { id: before.id };
    }
    const [row] = await tx.insert(garageService).values({ garageId: g, ...values }).returning({ id: garageService.id });
    const parts = v.parts ? await setParts(tx, g, ctx.user.id, row!.id, v.parts) : null;
    await logActivity(tx, ctx, {
      action: "create",
      entityType: "garage_service",
      entityId: row!.id,
      summary: `Added service ${summary}${parts ? `; ${parts.label}` : ""}`,
      after: { ...values, ...(parts && { parts: parts.after }) },
    });
    return row!;
  };
  let outcome;
  try {
    outcome = await db.transaction(save);
  } catch (err) {
    if (err instanceof PartGoneError) return { ok: false, message: err.message, fieldErrors: { [`parts.${err.index}.partId`]: [err.message] } };
    throw err;
  }
  if ("gone" in outcome) return { ok: false, message: GONE };
  if ("taken" in outcome) {
    const message = "You already have a service with this name. Edit that one instead.";
    return { ok: false, message, fieldErrors: { name: [message] } };
  }
  updateGarageTags(g, "services");
  return { ok: true, data: outcome, message: id ? `${v.name} saved.` : `${v.name} added.` };
}

/** The switch on a service's row: off keeps it here but out of every picker. */
export async function setGarageServiceActive(id: string, active: boolean): Promise<ActionResult> {
  if (!isUuid(id) || typeof active !== "boolean") return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertManageServices();
  } catch (err) {
    return forbidden(err);
  }
  const g = ctx.garage.id;
  const name = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ name: garageService.name, isActive: garageService.isActive })
      .from(garageService)
      .where(liveInGarage(garageService, g, isOwnService, eq(garageService.id, id)))
      .for("update");
    if (!row || row.isActive === active) return row?.name ?? null;
    await tx.update(garageService).set({ isActive: active, updatedAt: new Date() }).where(liveInGarage(garageService, g, isOwnService, eq(garageService.id, id)));
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "garage_service",
      entityId: id,
      summary: `Turned ${active ? "on" : "off"} service ${row.name}`,
      before: { isActive: row.isActive },
      after: { isActive: active },
    });
    return row.name;
  });
  if (!name) return { ok: false, message: GONE };
  updateGarageTags(g, "services");
  return { ok: true, data: undefined, message: `${name} is ${active ? "on" : "off"}.` };
}

/**
 * Delete a service. One already on an estimate, job card or invoice is archived instead: gone from
 * the garage's list and pickers, its row kept for those documents.
 */
export async function deleteGarageService(id: string): Promise<ActionResult<{ archived: boolean }>> {
  if (!isUuid(id)) return GONE_RESULT;
  let ctx;
  try {
    ctx = await assertManageServices();
  } catch (err) {
    return forbidden(err);
  }
  const g = ctx.garage.id;
  const removed = await db.transaction(async (tx) => {
    // The lock also blocks a line being added to it meanwhile (its foreign key needs the row).
    const [row] = await tx.select().from(garageService).where(liveInGarage(garageService, g, isOwnService, eq(garageService.id, id))).for("update");
    if (!row) return null;
    // tenant-scope: lines of this garage's own service, locked above
    const used = await Promise.all([
      tx.select({ id: estimateLine.id }).from(estimateLine).where(eq(estimateLine.garageServiceId, id)).limit(1),
      tx.select({ id: workOrderLine.id }).from(workOrderLine).where(eq(workOrderLine.garageServiceId, id)).limit(1),
      tx.select({ id: invoiceLine.id }).from(invoiceLine).where(eq(invoiceLine.garageServiceId, id)).limit(1),
    ]);
    const archived = used.some((r) => r.length > 0);
    if (archived) await tx.update(garageService).set({ deletedAt: new Date(), isActive: false }).where(and(eq(garageService.garageId, g), eq(garageService.id, id)));
    else await tx.delete(garageService).where(and(eq(garageService.garageId, g), eq(garageService.id, id)));
    await logActivity(tx, ctx, { action: archived ? "archive" : "delete", entityType: "garage_service", entityId: id, summary: `Deleted service ${row.name}`, before: row });
    return { name: row.name, archived };
  });
  if (!removed) return { ok: false, message: GONE };
  updateGarageTags(g, "services");
  return {
    ok: true,
    data: { archived: removed.archived },
    message: removed.archived ? `${removed.name} deleted. Job cards, estimates and invoices that use it keep it.` : `${removed.name} deleted.`,
  };
}

/** Rename a category on every service in it. */
export async function renameServiceCategory(input: RenameCategoryInput): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertManageServices();
  } catch (err) {
    return forbidden(err);
  }
  const parsed = renameCategorySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted fields.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const { from, to } = parsed.data;
  if (from === to) return { ok: true, data: undefined, message: "Nothing changed." };
  const g = ctx.garage.id;
  const outcome = await db.transaction(async (tx) => {
    await lockGarage(tx, g);
    const existing = await categoryInUse(tx, g, to);
    if (existing && existing.toLowerCase() !== from.toLowerCase()) return "taken" as const;
    const rows = await tx.update(garageService).set({ category: to, updatedAt: new Date() }).where(liveInGarage(garageService, g, isOwnService, eq(garageService.category, from))).returning({ id: garageService.id });
    if (rows.length === 0) return "gone" as const;
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "garage_service",
      summary: `Renamed service category ${from} to ${to}`,
      before: { category: from },
      after: { category: to, services: rows.map((r) => r.id) },
    });
    return null;
  });
  if (outcome === "gone") return { ok: false, message: CATEGORY_GONE };
  if (outcome === "taken") {
    const message = `You already have a category called ${to}.`;
    return { ok: false, message, fieldErrors: { to: [message] } };
  }
  updateGarageTags(g, "services");
  return { ok: true, data: undefined, message: `${from} is now ${to}.` };
}

/** Delete a category. Its services stay, under Other Services. */
export async function deleteServiceCategory(name: string): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertManageServices();
  } catch (err) {
    return forbidden(err);
  }
  if (typeof name !== "string" || !name) return { ok: false, message: CATEGORY_GONE };
  const g = ctx.garage.id;
  const moved = await db.transaction(async (tx) => {
    const rows = await tx.update(garageService).set({ category: null, updatedAt: new Date() }).where(liveInGarage(garageService, g, isOwnService, eq(garageService.category, name))).returning({ id: garageService.id });
    if (rows.length) {
      await logActivity(tx, ctx, {
        action: "delete",
        entityType: "garage_service",
        summary: `Deleted service category ${name}; its services moved to Other Services`,
        before: { category: name },
        after: { category: null, services: rows.map((r) => r.id) },
      });
    }
    return rows.length;
  });
  if (!moved) return { ok: false, message: CATEGORY_GONE };
  updateGarageTags(g, "services");
  return { ok: true, data: undefined, message: `${name} deleted. Its services are under Other Services.` };
}
