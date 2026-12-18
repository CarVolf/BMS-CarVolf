import { apiRoute, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { searchText } from "@bms-carvolf/core/server/api/forms";
import { searchCheckInVehicles } from "@bms-carvolf/core/features/check-in/actions";

/**
 * POST /api/v1/check-ins/vehicle-search with { "q": "MH12" }: the vehicle search of New Check-In and
 * Create Job Card (registration, owner mobile or owner name), each with any open job. The action
 * checks check_in/create, or job_sheets/create for Create Job Card.
 */
export const POST = apiRoute(async (request) => fromAction(await searchCheckInVehicles(searchText(await readJson(request)))));
