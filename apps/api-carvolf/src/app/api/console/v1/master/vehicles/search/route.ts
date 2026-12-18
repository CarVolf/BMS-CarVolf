import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { counts, line, masterSearch, type MasterRow } from "@bms-carvolf/core/server/api/console-master";
import { ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { bodyTypeLabel } from "@bms-carvolf/core/features/platform/masters/schemas";
import { listMakes, listModels, listVariants, vehicleMasterStats } from "@bms-carvolf/core/features/platform/masters/vehicle-queries";

const schema = masterSearch(["makes", "models", "variants"] as const);

/** POST /api/console/v1/master/vehicles/search: vehicle makes, models or variants. */
export const POST = consoleRoute({ area: "vehicle_master", read: true }, async (request) => {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the filters.", fieldErrorsFrom(parsed.error));
  const f = parsed.data;
  const params = { q: f.q || undefined, page: f.page, size: f.limit };
  let items: MasterRow[];
  let total: number;
  if (f.kind === "makes") {
    const r = await listMakes(params);
    total = r.total;
    items = r.rows.map((m) => ({ id: m.id, name: m.name, detail: line(m.segmentName, m.country), meta: counts([m.models, "model"], [m.variants, "variant"], [m.vehicles, "vehicle"]), status: m.status }));
  } else if (f.kind === "models") {
    const r = await listModels(params);
    total = r.total;
    items = r.rows.map((m) => ({ id: m.id, name: m.name, detail: line(m.makeName, m.bodyType && bodyTypeLabel(m.bodyType), m.launchYear), meta: counts([m.variants, "variant"], [m.vehicles, "vehicle"]), status: m.status }));
  } else {
    const r = await listVariants(params);
    total = r.total;
    items = r.rows.map((v) => ({ id: v.id, name: v.name, detail: line(`${v.makeName} ${v.modelName}`, v.fuelName, v.transmissionName, v.engineCc ? `${v.engineCc} cc` : null), meta: counts([v.vehicles, "vehicle"]), status: v.status }));
  }
  const stats = f.withSummary
    ? await vehicleMasterStats().then((s) => [{ label: "Makes", value: s.makes }, { label: "Models", value: s.models }, { label: "Variants", value: s.variants }, { label: "Vehicles", value: s.linkedVehicles }])
    : null;
  return ok({ items, page: f.page, limit: f.limit, total, stats });
});
