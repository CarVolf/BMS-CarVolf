import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { garageService, garageServicePart, part } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { can, hasFeature } from "@bms-carvolf/authorization/access";
import { db } from "../../server/db";
import { requireModule } from "../../server/auth/session";
import { isOwnService } from "./scope";
import { cleanSizePrices } from "./car-size";

/**
 * Settings → Services: every service the garage has, on or off, by category then name, with the
 * parts it brings onto a job card. Read fresh: this is the screen that edits them.
 */
export async function listOwnServices() {
  const ctx = await requireModule("settings");
  if (!hasFeature(ctx.access, "job_services")) return [];
  const g = ctx.garage.id;
  const [services, parts] = await Promise.all([
    db
      .select({
        id: garageService.id,
        name: garageService.name,
        category: garageService.category,
        sacCode: garageService.sacCode,
        price: garageService.price,
        sizePrices: garageService.sizePrices,
        minutes: garageService.minutes,
        taxRate: garageService.taxRate,
        isActive: garageService.isActive,
      })
      .from(garageService)
      .where(liveInGarage(garageService, g, isOwnService))
      .orderBy(asc(garageService.category), asc(garageService.name)),
    db
      .select({ serviceId: garageServicePart.garageServiceId, partId: garageServicePart.partId, quantity: garageServicePart.quantity })
      .from(garageServicePart)
      .innerJoin(part, and(eq(part.id, garageServicePart.partId), liveInGarage(part, g, eq(part.isActive, true))))
      .where(eq(garageServicePart.garageId, g))
      .orderBy(asc(garageServicePart.sortOrder)),
  ]);
  const byService = new Map<string, { partId: string; quantity: string }[]>();
  for (const { serviceId, ...p } of parts) byService.set(serviceId, [...(byService.get(serviceId) ?? []), p]);
  return services.map((s) => ({ ...s, sizePrices: cleanSizePrices(s.sizePrices), parts: byService.get(s.id) ?? [] }));
}
export type OwnServiceRow = Awaited<ReturnType<typeof listOwnServices>>[number];

/** The garage's parts, for the service form's picker. Only for people who can edit services. */
export async function servicePartOptions() {
  const ctx = await requireModule("settings");
  if (!hasFeature(ctx.access, "job_services") || !can(ctx.access, "settings", "settings")) return [];
  return db
    .select({ id: part.id, name: part.name, partNumber: part.partNumber, category: part.category, unit: part.unit })
    .from(part)
    .where(liveInGarage(part, ctx.garage.id, eq(part.isActive, true)))
    .orderBy(asc(part.name));
}
export type ServicePartOption = Awaited<ReturnType<typeof servicePartOptions>>[number];
