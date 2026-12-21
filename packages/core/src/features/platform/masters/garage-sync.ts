import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "../../../server/db/types";

/*
 * Service Master is the source of truth for the services garages offer. Garages can't edit
 * their copies (garage_service) anywhere in the garage app, so every copy follows the master:
 *
 *   - name, category, SAC, price (GST extra), time and GST are the master's;
 *   - a copy is active while the master service is Active, the garage's live plan offers it
 *     (a plan with no service list offers every active service; a garage without a live plan
 *     keeps what it had until it gets one) and its category wasn't left unticked for the garage
 *     when it was created (garage_service_category_exclusion);
 *   - an Active service its plan offers is added to every garage that doesn't have it yet,
 *     unless its category is excluded there.
 *
 * It runs inside every save that can change a copy (a service, a category, a plan's service
 * list, a garage's plan), so garages never need a separate sync step.
 * Copies are never deleted: old estimates, job cards and invoices point at them.
 */

const LIVE = sql`('trialing', 'active', 'past_due')`;

/** The garage's live plan has its own service list and the service isn't on it. */
const notOffered = (garageCol: SQL, serviceCol: SQL) => sql`exists (
  select 1 from garage_subscription s
  where s.garage_id = ${garageCol} and s.status in ${LIVE}
    and exists (select 1 from plan_service ps where ps.plan_id = s.plan_id)
    and not exists (select 1 from plan_service ps where ps.plan_id = s.plan_id and ps.service_id = ${serviceCol}))`;

/** The service's category was left unticked for the garage (garage_service_category_exclusion). */
const categoryExcluded = (garageCol: SQL, categoryCol: SQL) => sql`exists (
  select 1 from garage_service_category_exclusion e
  where e.garage_id = ${garageCol} and e.category_id = ${categoryCol})`;

/** The copy is live: the master is Active, the plan offers it and its category isn't excluded. */
const live = (garageCol: SQL) =>
  sql`(sm.status = 'active' and not ${notOffered(garageCol, sql`sm.id`)} and not ${categoryExcluded(garageCol, sql`sm.category_id`)})`;

export type SyncCounts = { updated: number; added: number };

/**
 * Bring garages' copies of these master services (null = every service) in line with the master;
 * `garageId` limits it to one garage.
 */
export async function syncGarageCopies(tx: Tx, serviceIds: string[] | null, garageId?: string): Promise<SyncCounts> {
  if (serviceIds && serviceIds.length === 0) return { updated: 0, added: 0 };
  const only = (col: SQL) => (serviceIds ? sql`and ${col} in (${sql.join(serviceIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``);
  const inGarage = (col: SQL) => (garageId ? sql`and ${col} = ${garageId}::uuid` : sql``);

  // tenant-scope: console sync of every garage's copy of a master service; each row keeps its garage.
  const updated = await tx.execute(sql`
    update garage_service gs set
      name = sm.name,
      category = sc.name,
      sac_code = sm.sac_code,
      price = sm.default_price,
      price_includes_tax = false,
      minutes = sm.default_minutes,
      tax_rate = sm.tax_rate,
      is_active = ${live(sql`gs.garage_id`)},
      updated_at = now()
    from service_master sm
    left join service_category sc on sc.id = sm.category_id
    where gs.service_master_id = sm.id ${only(sql`sm.id`)} ${inGarage(sql`gs.garage_id`)}
      and (gs.name is distinct from sm.name
        or gs.category is distinct from sc.name
        or gs.sac_code is distinct from sm.sac_code
        or gs.price is distinct from sm.default_price
        or gs.price_includes_tax
        or gs.minutes is distinct from sm.default_minutes
        or gs.tax_rate is distinct from sm.tax_rate
        or gs.is_active is distinct from ${live(sql`gs.garage_id`)})`);

  // tenant-scope: console adds offered master services to garages that don't have them yet.
  const added = await tx.execute(sql`
    insert into garage_service (id, garage_id, service_master_id, name, category, sac_code, price, minutes, tax_rate)
    select distinct on (g.id, sm.id) gen_random_uuid(), g.id, sm.id, sm.name, sc.name, sm.sac_code, sm.default_price, sm.default_minutes, sm.tax_rate
    from service_master sm
    left join service_category sc on sc.id = sm.category_id
    join garage_subscription s on s.status in ${LIVE}
    join garage g on g.id = s.garage_id and g.deleted_at is null
    where sm.status = 'active' ${only(sql`sm.id`)} ${inGarage(sql`g.id`)}
      and (not exists (select 1 from plan_service ps where ps.plan_id = s.plan_id)
           or exists (select 1 from plan_service ps where ps.plan_id = s.plan_id and ps.service_id = sm.id))
      and not ${categoryExcluded(sql`g.id`, sql`sm.category_id`)}
      and not exists (select 1 from garage_service x where x.garage_id = g.id and x.service_master_id = sm.id)
    on conflict do nothing`);

  return { updated: updated.rowCount ?? 0, added: added.rowCount ?? 0 };
}

/** Same, for every service a plan change can affect (all of them: a plan's list can change wholesale). */
export const syncAllGarageCopies = (tx: Tx) => syncGarageCopies(tx, null);

/** Every service for one garage, after it moves to another plan. */
export const syncGarageServices = (tx: Tx, garageId: string) => syncGarageCopies(tx, null, garageId);
