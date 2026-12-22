import "server-only";
import { hasFeature } from "@bms-carvolf/authorization/access";
import type { GarageContext } from "../../server/auth/session";
import { lineCatalogue } from "../estimates/queries";
import { getInventorySettings } from "../settings/settings-store";
import { CHARGE_KIND_LABELS, CHARGE_KINDS } from "../estimates/schemas";
import { canFilter, fittingCatalogue, partFits, type CarFit } from "./fitment";
import { vehicleFit } from "../inventory/parts/fit-queries";
import { GST_RATES } from "./schemas";

/*
 * GET /api/v1/options/job-card-lines: the line picker's catalogue for the mobile app, built on the
 * web's own lineCatalogue (garage-scoped, live stock at one branch) and the same fitment rule as
 * the web's part pickers (job-sheets/fitment.ts). Active items only.
 *
 * Units: prices are paise before GST and taxRate is basis points, as everywhere in the API's
 * responses. The line bodies the app sends back use the web forms' format: rupee strings
 * ("450.50") and taxRate as a string ("1800").
 *
 * Stock: with Track Inventory off (the default) `available` is "0" for every part, so the app shows
 * `inStock` only, never a number; `trackQuantity` says which.
 */

/** Where the vehicle sits in the Vehicle Master, for fitment; unplaced for a vehicle not in this garage. */
export async function vehicleCar(garageId: string, vehicleId: string): Promise<CarFit | null> {
  return vehicleFit(garageId, vehicleId);
}

/**
 * `showAll` (?all=1): every part, for a part the data doesn't link to this car yet. Otherwise the
 * parts that fit the car and universal parts; universal parts only when the car can't be placed.
 */
export async function lineOptions(ctx: GarageContext, branchId: string, car: CarFit | null, showAll = false) {
  const catalogue = await lineCatalogue(ctx.garage.id, branchId);
  const fitting = fittingCatalogue(
    { parts: catalogue.parts.filter((p) => p.isActive), services: catalogue.services.filter((s) => s.isActive) },
    car,
    showAll,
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
    // fits: the cars the part fits ("Maruti Suzuki Swift, Dzire", "Universal", or "" when none are recorded).
    parts: fitting.parts.map((p) => ({ id: p.id, partNumber: p.partNumber, name: p.name, brand: p.brand, unit: p.unit, unitPrice: p.sellingPrice, taxRate: p.taxRate, available: p.available, inStock: p.inStock, fits: p.fits, fitsVehicle: partFits(p, car) })),
    /** true: `parts` is cut to the vehicle's fitting parts; ask again with all=1 for every part. */
    filteredByVehicle: canFilter(car) && !showAll,
    /** false: the garage doesn't count stock; `available` is "0", show inStock only. */
    trackQuantity: catalogue.parts[0]?.trackQuantity ?? (await getInventorySettings(ctx.garage.id)).trackQuantity,
    chargeKinds: CHARGE_KINDS.map((key) => ({ key, label: CHARGE_KIND_LABELS[key] })),
    gstRates: [...GST_RATES],
  };
}
