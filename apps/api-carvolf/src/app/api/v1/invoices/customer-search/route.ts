import { apiRoute, fromAction, readJson } from "@bms-carvolf/core/server/api/handler";
import { searchText } from "@bms-carvolf/core/server/api/forms";
import { searchBillingCustomers } from "@bms-carvolf/core/features/invoices/actions";

/** POST /api/v1/invoices/customer-search with { "q": "…" }: counter-sale customers by name, mobile or code (invoices/create). */
export const POST = apiRoute(async (request) => fromAction(await searchBillingCustomers(searchText(await readJson(request)))));
