import "server-only";
import { eq } from "drizzle-orm";
import { vehicle, vehicleVariant } from "@bms-carvolf/database/schema";
import { liveInGarage } from "@bms-carvolf/database/scope";
import { hasFeature } from "@bms-carvolf/authorization/access";
import { db } from "../../server/db";
import type { GarageContext } from "../../server/auth/session";
import { lineCatalogue } from "../estimates/queries";
import { getInventorySettings } from "../settings/settings-store";
import { CHARGE_KIND_LABELS, CHARGE_KINDS } from "../estimates/schemas";
import { fittingCatalogue } from "./fitment";
import { GST_RATES } from "./schemas";

/*
 * GET /api/v1/options/job-card-lines: the line picker's catalogue for the mobile app, built on the
 * web's own lineCatalogue (garage-scoped, live stock at one branch) and the same fitment rule as
 * Create Job Card and the job card's Add Part. Active items only.
 *
 * Units: prices are paise before GST and taxRate is basis points, as everywhere in the API's
 * responses. The line bodies the app sends back use the web forms' format: rupee strings
 * ("450.50") and taxRate as a string ("1800").
 *
 * Stock: with Track Inventory off (the default) `available` is "0" for every part, so the app shows
 * `inStock` only, never a number; `trackQuantity` says which.
 */

/** The vehicle's master model, for fitment; null for a car typed by hand or a vehicle not in this garage. */
export async function vehicleModelId(garageId: string, vehicleId: string): Promise<string | null> {
  const [row] = await db
    .select({ modelId: vehicleVariant.modelId })
    .from(vehicle)
    .innerJoin(vehicleVariant, eq(vehicleVariant.id, vehicle.variantId))
    .where(liveInGarage(vehicle, garageId, eq(vehicle.id, vehicleId)));
  return row?.modelId ?? null;
}

export async function lineOptions(ctx: GarageContext, branchId: string, modelId: string | null) {
  const catalogue = await lineCatalogue(ctx.garage.id, branchId);
  const fitting = fittingCatalogue(
    { parts: catalogue.parts.filter((p) => p.isActive), services: catalogue.services.filter((s) => s.isActive) },
    modelId,
  );
  return {
    /** Off: the garage adds work as labour; service lines are refused. */
    servicesEnabled: hasFeature(ctx.access, "job_services"),
    services: fitting.services.map((s) => ({
      id: s.id,
      name: s.name,
      category: s.category,
      minutes: s.minutes,
      unitPrice: s.unitPrice,
      taxRate: s.taxRate,
      // The parts the service brings onto the job card; send the ones the person keeps as the line's parts.
      parts: s.parts.map((p) => ({ partId: p.partId, name: p.name, partNumber: p.partNumber, unit: p.unit, quantity: p.quantity, unitPrice: p.unitPrice, taxRate: p.taxRate, available: p.available, inStock: p.inStock })),
    })),
    parts: fitting.parts.map((p) => ({ id: p.id, partNumber: p.partNumber, name: p.name, brand: p.brand, unit: p.unit, unitPrice: p.sellingPrice, taxRate: p.taxRate, available: p.available, inStock: p.inStock })),
    /** false: the garage doesn't count stock; `available` is "0", show inStock only. */
    trackQuantity: catalogue.parts[0]?.trackQuantity ?? (await getInventorySettings(ctx.garage.id)).trackQuantity,
    chargeKinds: CHARGE_KINDS.map((key) => ({ key, label: CHARGE_KIND_LABELS[key] })),
    gstRates: [...GST_RATES],
  };
}
