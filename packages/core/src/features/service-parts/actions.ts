"use server";

import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../../server/db";
import { garageService, garageServicePart, part, serviceMasterPart } from "@bms-carvolf/database/schema";
import { assertCan, ForbiddenError } from "../../server/auth/session";
import { logActivity } from "../../server/audit";
import { fieldErrorsFrom, type ActionResult } from "../../lib/action";
import { fromMilli, toMilli } from "../../lib/quantity";
import { servicePartsSchema, type ServicePartsInput } from "./schemas";

/** Settings → Service Parts: replace one service's parts (Settings configure right). */
export async function saveServiceParts(garageServiceId: string, input: ServicePartsInput): Promise<ActionResult> {
  let ctx;
  try {
    ctx = await assertCan("settings", "settings");
  } catch (err) {
    if (err instanceof ForbiddenError) return { ok: false, message: err.message };
    throw err;
  }
  if (!/^[0-9a-f-]{36}$/i.test(garageServiceId)) return { ok: false, message: "This service no longer exists." };
  const parsed = servicePartsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the highlighted rows.", fieldErrors: fieldErrorsFrom(parsed.error) };
  const rows = parsed.data.rows;
  const g = ctx.garage.id;

  const outcome = await db.transaction(async (tx) => {
    const [svc] = await tx
      .select({ id: garageService.id, name: garageService.name, masterId: garageService.serviceMasterId })
      .from(garageService)
      .where(and(eq(garageService.id, garageServiceId), eq(garageService.garageId, g)))
      .for("update");
    if (!svc) return "This service no longer exists.";
    const partIds = rows.map((r) => r.partId);
    const found = partIds.length
      ? await tx.select({ id: part.id, name: part.name }).from(part).where(and(eq(part.garageId, g), isNull(part.deletedAt), inArray(part.id, partIds))).orderBy(asc(part.id)).for("key share")
      : [];
    if (found.length !== partIds.length) return "A part is no longer in your inventory. Choose again.";
    const typeIds = rows.map((r) => r.masterPartId).filter((m): m is string => Boolean(m));
    if (typeIds.length) {
      const types = svc.masterId
        ? await tx.select({ id: serviceMasterPart.id }).from(serviceMasterPart).where(and(eq(serviceMasterPart.serviceId, svc.masterId), inArray(serviceMasterPart.id, typeIds)))
        : [];
      if (types.length !== new Set(typeIds).size) return "A part type changed in CarVolf's Service Master. Reload and choose again.";
    }
    await tx.delete(garageServicePart).where(and(eq(garageServicePart.garageId, g), eq(garageServicePart.garageServiceId, svc.id)));
    if (rows.length) {
      await tx.insert(garageServicePart).values(
        rows.map((r, i) => ({ garageId: g, garageServiceId: svc.id, partId: r.partId, quantity: fromMilli(toMilli(r.quantity)), masterPartId: r.masterPartId, sortOrder: i, updatedBy: ctx.user.id })),
      );
    }
    const names = new Map(found.map((f) => [f.id, f.name]));
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "garage_service",
      entityId: svc.id,
      summary: rows.length ? `Set the parts for ${svc.name}: ${rows.map((r) => `${names.get(r.partId)} × ${r.quantity}`).join(", ")}` : `Cleared the parts for ${svc.name}`,
      after: { parts: rows },
    });
    return null;
  });
  if (outcome) return { ok: false, message: outcome };
  return { ok: true, data: undefined, message: "Service parts saved." };
}
