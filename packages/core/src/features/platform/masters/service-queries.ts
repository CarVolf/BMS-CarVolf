import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../../../server/db";
import { branch, garage, garageService, garageSubscription, partCategoryMaster, plan, serviceCategory, serviceMaster, state } from "@bms-carvolf/database/schema";
import { requirePlatform } from "../../../server/auth/session";
import type { PlatformArea } from "@bms-carvolf/config/modules";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { likePattern, UUID_RE, uuidOrUndefined } from "./server";
import { MASTER_STATUSES, type MasterStatus } from "./schemas";
import { planOrder } from "../../subscription/plan-order";

export const SERVICE_SORT = ["name", "category", "price", "minutes", "garages", "overrides", "status"] as const;
export const OVERRIDE_SORT = ["garage", "price", "minutes"] as const;

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;

export type CategoryRow = { id: string; name: string; sortOrder: number; services: number; active: number };

/** `area`: the console area the calling page belongs to (Plans → Plan Services reads these too). */
export async function listServiceCategories(area: PlatformArea = "service_master"): Promise<CategoryRow[]> {
  await requirePlatform(area);
  return db
    .select({
      id: serviceCategory.id,
      name: serviceCategory.name,
      sortOrder: serviceCategory.sortOrder,
      services: sql<number>`(select count(*)::int from service_master sm where sm.category_id = "service_category"."id")`,
      active: sql<number>`(select count(*)::int from service_master sm where sm.category_id = "service_category"."id" and sm.status = 'active')`,
    })
    .from(serviceCategory)
    .orderBy(asc(serviceCategory.sortOrder), asc(serviceCategory.name));
}

/** `allServices`: the plan has no list of its own, so it offers every active master service. */
export type PlanColumn = { id: string; name: string; isActive: boolean; allServices: boolean };

export async function listPlanColumns(area: PlatformArea = "service_master"): Promise<PlanColumn[]> {
  await requirePlatform(area);
  return db
    .select({
      id: plan.id,
      name: plan.name,
      isActive: plan.isActive,
      allServices: sql<boolean>`not exists (select 1 from plan_service ps where ps.plan_id = "plan"."id")`,
    })
    .from(plan)
    .where(isNull(plan.archivedAt))
    .orderBy(...planOrder);
}

// Garages offering the service, and those whose own price or time differs from the master.
// Outer columns fully qualified (see vehicle-queries.ts).
const garagesOffering = sql<number>`(select count(distinct gs.garage_id)::int from garage_service gs where gs.service_master_id = "service_master"."id")`;
const garagesOverriding = sql<number>`(select count(distinct gs.garage_id)::int from garage_service gs where gs.service_master_id = "service_master"."id"
  and (gs.price <> "service_master"."default_price" or gs.minutes <> "service_master"."default_minutes" or gs.price_includes_tax))`;
/** The part types a master service uses, in order, with their names. */
const masterParts = sql<{ partCategoryId: string; name: string; quantity: string }[]>`coalesce((select json_agg(json_build_object('partCategoryId', smp.part_category_id, 'name', pc.name, 'quantity', smp.quantity::text) order by smp.sort_order)
  from service_master_part smp join part_category_master pc on pc.id = smp.part_category_id where smp.service_id = "service_master"."id"), '[]'::json)`;
const planIds = sql<string[]>`coalesce((select array_agg(ps.plan_id::text) from plan_service ps where ps.service_id = "service_master"."id"), '{}')`;

export type ServiceRow = {
  id: string;
  categoryId: string;
  categoryName: string;
  name: string;
  description: string | null;
  sacCode: string | null;
  defaultPrice: number;
  defaultMinutes: number;
  taxRate: number;
  status: MasterStatus;
  garages: number;
  overrides: number;
  planIds: string[];
  parts: { partCategoryId: string; name: string; quantity: string }[];
};
export type ServiceFilters = { categoryId?: string; status?: string };

export async function listServices(params: ListParams, filters: ServiceFilters = {}, area: PlatformArea = "service_master"): Promise<{ rows: ServiceRow[]; total: number }> {
  await requirePlatform(area);
  const q = params.q?.trim();
  const categoryId = uuidOrUndefined(filters.categoryId);
  const status = filters.status && (MASTER_STATUSES as readonly string[]).includes(filters.status) ? (filters.status as MasterStatus) : undefined;
  const where = and(
    q ? or(ilike(serviceMaster.name, likePattern(q)), ilike(serviceMaster.sacCode, likePattern(q))) : undefined,
    categoryId ? eq(serviceMaster.categoryId, categoryId) : undefined,
    status ? eq(serviceMaster.status, status) : undefined,
  );
  const sortCol =
    {
      name: serviceMaster.name,
      category: serviceCategory.sortOrder,
      price: serviceMaster.defaultPrice,
      minutes: serviceMaster.defaultMinutes,
      garages: garagesOffering,
      overrides: garagesOverriding,
      status: serviceMaster.status,
    }[params.sort?.field ?? "category"] ?? serviceCategory.sortOrder;
  const order = params.sort?.dir === "desc" ? desc(sortCol) : asc(sortCol);
  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        id: serviceMaster.id,
        categoryId: serviceMaster.categoryId,
        categoryName: serviceCategory.name,
        name: serviceMaster.name,
        description: serviceMaster.description,
        sacCode: serviceMaster.sacCode,
        defaultPrice: serviceMaster.defaultPrice,
        defaultMinutes: serviceMaster.defaultMinutes,
        taxRate: serviceMaster.taxRate,
        status: serviceMaster.status,
        garages: garagesOffering,
        overrides: garagesOverriding,
        planIds,
        parts: masterParts,
      })
      .from(serviceMaster)
      .innerJoin(serviceCategory, eq(serviceCategory.id, serviceMaster.categoryId))
      .where(where)
      .orderBy(order, asc(serviceCategory.sortOrder), asc(serviceMaster.name))
      .limit(params.size)
      .offset(offsetOf(params)),
    db.select({ n: count() }).from(serviceMaster).innerJoin(serviceCategory, eq(serviceCategory.id, serviceMaster.categoryId)).where(where),
  ]);
  return { rows, total: totalRow!.n };
}

export async function getService(id: string): Promise<ServiceRow | null> {
  await requirePlatform("service_master");
  if (!UUID_RE.test(id)) return null;
  const [row] = await db
    .select({
      id: serviceMaster.id,
      categoryId: serviceMaster.categoryId,
      categoryName: serviceCategory.name,
      name: serviceMaster.name,
      description: serviceMaster.description,
      sacCode: serviceMaster.sacCode,
      defaultPrice: serviceMaster.defaultPrice,
      defaultMinutes: serviceMaster.defaultMinutes,
      taxRate: serviceMaster.taxRate,
      status: serviceMaster.status,
      garages: garagesOffering,
      overrides: garagesOverriding,
      planIds,
      parts: masterParts,
    })
    .from(serviceMaster)
    .innerJoin(serviceCategory, eq(serviceCategory.id, serviceMaster.categoryId))
    .where(eq(serviceMaster.id, id));
  return row ?? null;
}

export type OverrideRow = {
  garageId: string;
  garageName: string;
  garageCode: string;
  garageStatus: string;
  planName: string | null;
  /** The garage-wide price and time (null when only branch rows exist). */
  price: number | null;
  minutes: number | null;
  priceIncludesTax: boolean;
  branchRows: number;
  changed: boolean;
};

/** Garages offering one master service, with their price and time against the master. Read-only. */
export async function listGarageOverrides(
  service: Pick<ServiceRow, "id" | "defaultPrice" | "defaultMinutes">,
  params: ListParams,
  opts: { changedOnly: boolean },
): Promise<{ rows: OverrideRow[]; total: number }> {
  await requirePlatform("service_master");
  const q = params.q?.trim();
  const differs = sql`(${garageService.price} <> ${service.defaultPrice} or ${garageService.minutes} <> ${service.defaultMinutes} or ${garageService.priceIncludesTax})`;
  const changed = sql<boolean>`bool_or(${differs})`;
  const where = and(
    eq(garageService.serviceMasterId, service.id),
    isNull(garage.deletedAt),
    q ? or(ilike(garage.name, likePattern(q)), ilike(garage.code, likePattern(q))) : undefined,
  );
  const price = sql<number | null>`max(${garageService.price}) filter (where ${garageService.branchId} is null)`;
  const minutes = sql<number | null>`max(${garageService.minutes}) filter (where ${garageService.branchId} is null)`;
  const grouped = db
    .select({
      garageId: garageService.garageId,
      garageName: sql<string>`${garage.name}`.as("garage_name"),
      garageCode: sql<string>`${garage.code}`.as("garage_code"),
      garageStatus: sql<string>`${garage.status}::text`.as("garage_status"),
      planName: sql<string | null>`${plan.name}`.as("plan_name"),
      price: price.as("price"),
      minutes: minutes.as("minutes"),
      priceIncludesTax: sql<boolean>`bool_or(${garageService.priceIncludesTax}) filter (where ${garageService.branchId} is null)`.as("price_includes_tax"),
      branchRows: sql<number>`(count(*) filter (where ${garageService.branchId} is not null))::int`.as("branch_rows"),
      changed: changed.as("changed"),
    })
    .from(garageService)
    .innerJoin(garage, eq(garage.id, garageService.garageId))
    .leftJoin(garageSubscription, and(eq(garageSubscription.garageId, garage.id), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION])))
    .leftJoin(plan, eq(plan.id, garageSubscription.planId))
    .where(where)
    .groupBy(garageService.garageId, garage.name, garage.code, garage.status, plan.name)
    .having(opts.changedOnly ? changed : undefined)
    .as("o");

  const sortCol = { garage: grouped.garageName, price: grouped.price, minutes: grouped.minutes }[params.sort?.field ?? "garage"] ?? grouped.garageName;
  const order = params.sort?.dir === "desc" ? desc(sortCol) : asc(sortCol);
  const [rows, [totalRow]] = await Promise.all([
    db.select().from(grouped).orderBy(order, asc(grouped.garageName)).limit(params.size).offset(offsetOf(params)),
    db.select({ n: count() }).from(grouped),
  ]);
  return {
    rows: rows.map((r) => ({
      ...r,
      // max() over bigint comes back as a string.
      price: r.price == null ? null : Number(r.price),
      minutes: r.minutes == null ? null : Number(r.minutes),
      priceIncludesTax: Boolean(r.priceIncludesTax),
      changed: Boolean(r.changed),
      branchRows: Number(r.branchRows),
    })),
    total: totalRow!.n,
  };
}

/** Services with their plan availability, for Plans → Plan Services. */
export async function listPlanMatrix(params: ListParams, filters: ServiceFilters = {}) {
  return listServices({ ...params, sort: params.sort ?? { field: "category", dir: "asc" } }, filters, "plans");
}

// ---------- Catalogue with a garage scope (Service Master page) ----------

/** Which garages the Service Master is looking at: all, those with a branch in one state, or one garage. */
export type ServiceScope = { stateId?: string; garageId?: string };
export type ScopeOption = { value: string; label: string };

/** Garages in scope: onboarded (not pending approval) and not archived. */
function scopeGarages(scope: ServiceScope) {
  return sql`(select g.id from garage g where g.deleted_at is null and g.status <> 'pending'
    ${scope.stateId ? sql`and exists (select 1 from branch b where b.garage_id = g.id and b.deleted_at is null and b.state_id = ${scope.stateId})` : sql``}
    ${scope.garageId ? sql`and g.id = ${scope.garageId}` : sql``})`;
}

const differs = sql`(gs.price <> sm.default_price or gs.minutes <> sm.default_minutes or gs.price_includes_tax)`;

export type ScopeSummary = {
  states: ScopeOption[];
  garages: ScopeOption[];
  /** Onboarded garages in scope. */
  garageCount: number;
  /** Of those, garages whose own price or time differs from the master for any service. */
  customised: number;
  state: ScopeOption | null;
  garage: (ScopeOption & { code: string }) | null;
};

export async function serviceScopeSummary(raw: ServiceScope): Promise<ScopeSummary> {
  await requirePlatform("service_master");
  const stateId = uuidOrUndefined(raw.stateId);
  const garageId = uuidOrUndefined(raw.garageId);
  const scope = { stateId, garageId };
  const inState = stateId
    ? sql`exists (select 1 from branch b where b.garage_id = ${garage.id} and b.deleted_at is null and b.state_id = ${stateId})`
    : undefined;
  const [states, garages, [counts]] = await Promise.all([
    // States where at least one onboarded garage has a branch.
    db
      .selectDistinct({ value: state.id, label: state.name })
      .from(state)
      .innerJoin(branch, and(eq(branch.stateId, state.id), isNull(branch.deletedAt)))
      .innerJoin(garage, and(eq(garage.id, branch.garageId), isNull(garage.deletedAt), sql`${garage.status} <> 'pending'`))
      .orderBy(asc(state.name)),
    db
      .select({ value: garage.id, label: garage.name, code: garage.code })
      .from(garage)
      .where(and(isNull(garage.deletedAt), sql`${garage.status} <> 'pending'`, inState))
      .orderBy(asc(garage.name))
      .limit(500),
    db.execute<{ garages: number; customised: number }>(sql`select
      (select count(*)::int from ${scopeGarages(scope)} sg) as garages,
      (select count(distinct gs.garage_id)::int from garage_service gs join service_master sm on sm.id = gs.service_master_id
        where gs.garage_id in ${scopeGarages(scope)} and ${differs}) as customised`).then((r) => r.rows),
  ]);
  const g = garageId ? garages.find((x) => x.value === garageId) : undefined;
  return {
    states,
    garages: garages.map(({ value, label, code }) => ({ value, label: `${label} (${code})` })),
    garageCount: Number(counts?.garages ?? 0),
    customised: Number(counts?.customised ?? 0),
    state: stateId ? (states.find((x) => x.value === stateId) ?? null) : null,
    garage: g ? { value: g.value, label: g.label, code: g.code } : null,
  };
}

export type CatalogueRow = ServiceRow & {
  sortOrder: number;
  /** One garage in scope: its own garage-wide price and time (null when it doesn't offer the service). */
  garagePrice: number | null;
  garageMinutes: number | null;
  /** A state or all garages in scope: how many of them differ from the master on this service. */
  customised: number;
};

/** Every master service in catalogue order (category, then drag order), with the scope's numbers. */
export async function listCatalogue(filters: { categoryId?: string; q?: string }, raw: ServiceScope): Promise<CatalogueRow[]> {
  await requirePlatform("service_master");
  const scope = { stateId: uuidOrUndefined(raw.stateId), garageId: uuidOrUndefined(raw.garageId) };
  const q = filters.q?.trim();
  const categoryId = uuidOrUndefined(filters.categoryId);
  const own = (col: "price" | "minutes") =>
    scope.garageId
      ? sql<number | null>`(select max(gs.${sql.raw(col)}) from garage_service gs where gs.service_master_id = "service_master"."id" and gs.garage_id = ${scope.garageId} and gs.branch_id is null)`
      : sql<number | null>`null::int`;
  const customised = sql<number>`(select count(distinct gs.garage_id)::int from garage_service gs join service_master sm on sm.id = gs.service_master_id
    where gs.service_master_id = "service_master"."id" and gs.garage_id in ${scopeGarages(scope)} and ${differs})`;
  const rows = await db
    .select({
      id: serviceMaster.id,
      categoryId: serviceMaster.categoryId,
      categoryName: serviceCategory.name,
      name: serviceMaster.name,
      description: serviceMaster.description,
      sacCode: serviceMaster.sacCode,
      defaultPrice: serviceMaster.defaultPrice,
      defaultMinutes: serviceMaster.defaultMinutes,
      taxRate: serviceMaster.taxRate,
      status: serviceMaster.status,
      sortOrder: serviceMaster.sortOrder,
      garages: garagesOffering,
      overrides: garagesOverriding,
      planIds,
      parts: masterParts,
      garagePrice: own("price"),
      garageMinutes: own("minutes"),
      customised,
    })
    .from(serviceMaster)
    .innerJoin(serviceCategory, eq(serviceCategory.id, serviceMaster.categoryId))
    .where(
      and(
        q ? or(ilike(serviceMaster.name, likePattern(q)), ilike(serviceMaster.sacCode, likePattern(q)), ilike(serviceCategory.name, likePattern(q))) : undefined,
        categoryId ? eq(serviceMaster.categoryId, categoryId) : undefined,
      ),
    )
    .orderBy(asc(serviceCategory.sortOrder), asc(serviceMaster.sortOrder), asc(serviceMaster.name));
  return rows.map((r) => ({
    ...r,
    garagePrice: r.garagePrice == null ? null : Number(r.garagePrice),
    garageMinutes: r.garageMinutes == null ? null : Number(r.garageMinutes),
    customised: Number(r.customised),
  }));
}

/** Shared part categories, for choosing a master service's part types. */
export async function partTypeOptions(): Promise<{ value: string; label: string }[]> {
  await requirePlatform("service_master");
  return db.select({ value: partCategoryMaster.id, label: partCategoryMaster.name }).from(partCategoryMaster).orderBy(asc(partCategoryMaster.name));
}
