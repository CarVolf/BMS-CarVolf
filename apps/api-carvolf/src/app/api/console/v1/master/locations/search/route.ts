import { fieldErrorsFrom } from "@bms-carvolf/core/lib/action";
import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { counts, line, masterSearch, type MasterRow } from "@bms-carvolf/core/server/api/console-master";
import { ApiError, ok, readJson } from "@bms-carvolf/core/server/api/handler";
import { listCities, listStates, locationStats } from "@bms-carvolf/core/features/platform/masters/location-queries";

const schema = masterSearch(["states", "cities"] as const);

/** POST /api/console/v1/master/locations/search: states and union territories, or cities. */
export const POST = consoleRoute({ area: "locations", read: true }, async (request) => {
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) throw new ApiError(422, "validation_failed", "Check the filters.", fieldErrorsFrom(parsed.error));
  const f = parsed.data;
  const params = { q: f.q || undefined, page: f.page, size: f.limit };
  let items: MasterRow[];
  let total: number;
  if (f.kind === "states") {
    const r = await listStates(params);
    total = r.total;
    items = r.rows.map((s) => ({ id: s.id, name: s.name, detail: line(s.isUnionTerritory ? "Union Territory" : "State", `Code ${s.code}`, `GST ${s.gstCode}`), meta: counts([s.cities, "city", "cities"], [s.used, "garage"]), status: null, values: { name: s.name, code: s.code, gstCode: s.gstCode, isUnionTerritory: s.isUnionTerritory } }));
  } else {
    const r = await listCities(params);
    total = r.total;
    items = r.rows.map((c) => ({ id: c.id, name: c.name, detail: c.stateName, meta: counts([c.used, "garage"]), status: null, values: { stateId: c.stateId, name: c.name } }));
  }
  const stats = f.withSummary
    ? await locationStats().then((s) => [{ label: "States", value: s.states }, { label: "Union Territories", value: s.territories }, { label: "Cities", value: s.cities }])
    : null;
  return ok({ items, page: f.page, limit: f.limit, total, stats });
});
