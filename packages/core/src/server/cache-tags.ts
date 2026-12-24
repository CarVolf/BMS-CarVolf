import "server-only";
import { revalidateTag, updateTag } from "next/cache";
import { inRouteHandler } from "./surface";

/*
 * Cache tags for garage reference data (docs/architecture/garage-backup-and-caching.md → Part 1).
 * Every tag carries the garage id, so one garage's writes never clear or reach another garage's
 * entries. Every cached entry also carries the umbrella tag `garage:<id>`, which a restore or a
 * platform erase clears in one call.
 *
 * Clear tags with `clearCacheTag` / `updateGarageTags`: Next's updateTag (read-your-own-writes) works
 * only in Server Actions and throws in a route handler, after the write has committed. Actions are
 * shared with CarVolf-API's route handlers, so these pick: updateTag in an action, an immediate
 * expiry (revalidateTag with expire 0) in a route handler. `expireGarageTags` always expires.
 */

/** Clears one cache tag after a write, from a Server Action or a route handler alike. */
export function clearCacheTag(tag: string): void {
  if (inRouteHandler()) revalidateTag(tag, { expire: 0 });
  else updateTag(tag);
}

export type GarageCacheArea = "settings" | "tax" | "services" | "bays" | "roles" | "part-catalog" | "plan";

export const garageTag = (garageId: string) => `garage:${garageId}`;
export const garageAreaTag = (garageId: string, area: GarageCacheArea) => `garage:${garageId}:${area}`;

/*
 * Cache lifetimes, in seconds. Kept well under the "hours" profile on purpose: the console is a
 * separate deployment of this code, so its writes (support mode, platform masters, plans) clear
 * only the console's own cache. A garage-app entry the console changed stays stale until it
 * revalidates. CarVolf-API, which the phone apps write through, is separate too. Writes made in the
 * garage web app clear their tags straight away, so these only bound staleness from the other two.
 * `stale` matches the session's client stale time (src/server/auth/session.ts).
 */
/** Data the garage itself edits on the web only (settings, tax rates, bays, roles). */
export const GARAGE_CACHE_LIFE = { stale: 60, revalidate: 600, expire: 3600 };
/** Data also written where this app can't clear its cache (own part lists, services): at most a few minutes stale. */
export const CONSOLE_CACHE_LIFE = { stale: 60, revalidate: 60, expire: 300 };

/** Both tags for a cached reader: `cacheTag(...garageCacheTags(id, "tax"))`. */
export function garageCacheTags(garageId: string, area: GarageCacheArea): [string, string] {
  return [garageAreaTag(garageId, area), garageTag(garageId)];
}

/** After the transaction commits (a Server Action or a route handler). No areas = everything for the garage. */
export function updateGarageTags(garageId: string, ...areas: GarageCacheArea[]) {
  if (areas.length === 0) clearCacheTag(garageTag(garageId));
  for (const area of areas) clearCacheTag(garageAreaTag(garageId, area));
}

/** From a route handler or cron, after the transaction commits. No areas = everything for the garage. */
export function expireGarageTags(garageId: string, ...areas: GarageCacheArea[]) {
  if (areas.length === 0) revalidateTag(garageTag(garageId), { expire: 0 });
  for (const area of areas) revalidateTag(garageAreaTag(garageId, area), { expire: 0 });
}
