"use server";

import { assertGarage } from "../../server/auth/session";
import { EMPTY_RESULTS, type SearchResults } from "./match";
import { searchGarage } from "./queries";

/** The header search box. Read-only; scoped to the signed-in person's garage and module rights. */
export async function searchRecords(query: string): Promise<SearchResults> {
  const ctx = await assertGarage();
  if (typeof query !== "string") return EMPTY_RESULTS;
  return searchGarage({ garageId: ctx.garage.id, access: ctx.access }, query);
}
