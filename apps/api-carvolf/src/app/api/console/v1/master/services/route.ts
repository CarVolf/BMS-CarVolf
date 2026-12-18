import { consoleRoute } from "@bms-carvolf/core/server/api/console-handler";
import { counts } from "@bms-carvolf/core/server/api/console-master";
import { ok } from "@bms-carvolf/core/server/api/handler";
import { listFacilities } from "@bms-carvolf/core/features/platform/masters/facility-queries";
import { listServiceCategories } from "@bms-carvolf/core/features/platform/masters/service-queries";

/** GET /api/console/v1/master/services: service categories with their counts, and branch facilities. Read only. */
export const GET = consoleRoute({ area: "service_master" }, async () => {
  const [categories, facilities] = await Promise.all([listServiceCategories(), listFacilities()]);
  return ok({
    categories: categories.map((c) => ({ id: c.id, name: c.name, detail: null, meta: counts([c.services, "service"], [c.active, "active", "active"]), status: null })),
    facilities: facilities.map((f) => ({ id: f.id, name: f.name, detail: null, meta: counts([f.branches, "branch", "branches"]), status: null })),
  });
});
