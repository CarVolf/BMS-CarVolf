import "server-only";
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../../../server/db";
import {
  account,
  activityLog,
  branch,
  city,
  garage,
  garageProduct,
  garageService,
  garageSubscription,
  plan,
  planService,
  role,
  serviceCategory,
  staff,
  state,
  vehicle,
} from "@bms-carvolf/database/schema";
import { requirePlatform } from "../../../server/auth/session";
import { offsetOf, type ListParams } from "../../../lib/list-params";
import { LIVE_SUBSCRIPTION_STATUSES } from "../../subscription/rules";
import { garageUsage, liveSubscription } from "../../subscription/usage";
import { readBrandColor } from "../../garage-profile/brand-color-store";
import { activeMasterServices } from "../provision";
import { DEFAULT_PRODUCTS, productDef, productLines, RELEASED_PRODUCTS, type ProductKey } from "@bms-carvolf/config/products";
import type { GarageFilters, GarageStatus } from "./schemas";

/*
 * Console reads for the Garages area. Every function authorises itself with
 * requirePlatform("garages"); these read across tenants by design (CarVolf support view).
 */

export const GARAGE_SORT = ["name", "joined", "status", "vehicles"] as const;

const ownerName = sql<string | null>`(select ${staff.name} from ${staff} inner join ${role} on ${role.id} = ${staff.roleId}
  where ${staff.garageId} = ${garage.id} and ${role.key} = 'garage_admin' and ${staff.deletedAt} is null order by ${staff.createdAt} limit 1)`;
const ownerEmail = sql<string | null>`(select ${staff.email} from ${staff} inner join ${role} on ${role.id} = ${staff.roleId}
  where ${staff.garageId} = ${garage.id} and ${role.key} = 'garage_admin' and ${staff.deletedAt} is null order by ${staff.createdAt} limit 1)`;
const vehicleCount = sql<number>`(select count(*) from ${vehicle} where ${vehicle.garageId} = "garage"."id" and ${vehicle.deletedAt} is null)`.mapWith(Number);

const storedProducts = sql<string[]>`coalesce((select json_agg(gp.product_key) from garage_product gp where gp.garage_id = "garage"."id"), '[]'::json)`;
/** The garage has this line: a row for it, or no rows at all and it is a default (`productLines`). */
const hasProduct = (key: ProductKey) => {
  const row = sql`exists (select 1 from garage_product gp where gp.garage_id = "garage"."id" and gp.product_key = ${key})`;
  return DEFAULT_PRODUCTS.includes(key) ? sql`(${row} or not exists (select 1 from garage_product gp where gp.garage_id = "garage"."id"))` : row;
};

export type GarageRow = {
  id: string;
  name: string;
  code: string;
  status: GarageStatus;
  ownerName: string | null;
  ownerEmail: string | null;
  city: string | null;
  state: string | null;
  planId: string | null;
  planName: string | null;
  cycle: "monthly" | "yearly" | null;
  vehicles: number;
  /** Product lines the garage has, in display order. */
  products: ProductKey[];
  createdAt: Date;
  /** Set when the garage is archived (soft-deleted). */
  archivedAt: Date | null;
};

function baseQuery(filters: GarageFilters) {
  const q = filters.q;
  const where = and(
    filters.archived ? isNotNull(garage.deletedAt) : isNull(garage.deletedAt),
    q ? or(ilike(garage.name, `%${q}%`), ilike(garage.code, `%${q}%`), ilike(garage.gstin, `%${q}%`), ilike(garage.email, `%${q}%`), sql`${ownerEmail} ilike ${`%${q}%`}`) : undefined,
    filters.status ? eq(garage.status, filters.status) : undefined,
    filters.planId ? eq(garageSubscription.planId, filters.planId) : undefined,
    filters.cityId ? eq(branch.cityId, filters.cityId) : undefined,
    filters.product ? hasProduct(filters.product) : undefined,
  ) as SQL;
  return where;
}

const rowSelect = {
  id: garage.id,
  name: garage.name,
  code: garage.code,
  status: garage.status,
  ownerName,
  ownerEmail,
  city: city.name,
  state: state.name,
  planId: garageSubscription.planId,
  planName: plan.name,
  cycle: garageSubscription.cycle,
  vehicles: vehicleCount,
  products: storedProducts,
  createdAt: garage.createdAt,
  archivedAt: garage.deletedAt,
};

const toRow = (r: { products: string[] }) => ({ ...r, products: productLines(r.products) }) as GarageRow;

function listFrom() {
  return db
    .select(rowSelect)
    .from(garage)
    .leftJoin(branch, and(eq(branch.garageId, garage.id), eq(branch.isPrimary, true), isNull(branch.deletedAt)))
    .leftJoin(city, eq(branch.cityId, city.id))
    .leftJoin(state, eq(branch.stateId, state.id))
    .leftJoin(garageSubscription, and(eq(garageSubscription.garageId, garage.id), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION_STATUSES])))
    .leftJoin(plan, eq(garageSubscription.planId, plan.id));
}

export async function listGarages(params: ListParams, filters: GarageFilters): Promise<{ rows: GarageRow[]; total: number }> {
  await requirePlatform("garages");
  const where = baseQuery(filters);
  const sortCol = { name: garage.name, joined: garage.createdAt, status: garage.status, vehicles: vehicleCount }[params.sort?.field ?? "joined"] ?? garage.createdAt;
  const dir = params.sort ? params.sort.dir : "desc";
  const [rows, [totalRow]] = await Promise.all([
    listFrom()
      .where(where)
      .orderBy(dir === "desc" ? desc(sortCol) : asc(sortCol), asc(garage.code))
      .limit(params.size)
      .offset(offsetOf(params)),
    db
      .select({ total: count() })
      .from(garage)
      .leftJoin(branch, and(eq(branch.garageId, garage.id), eq(branch.isPrimary, true), isNull(branch.deletedAt)))
      .leftJoin(garageSubscription, and(eq(garageSubscription.garageId, garage.id), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION_STATUSES])))
      .where(where),
  ]);
  return { rows: rows.map(toRow), total: totalRow!.total };
}

/** Same rows as the list (all pages, capped) for CSV. Callers must have passed assertPlatform("garages"). */
export async function garagesForExport(filters: GarageFilters): Promise<GarageRow[]> {
  const rows = await listFrom().where(baseQuery(filters)).orderBy(asc(garage.code)).limit(10_000);
  return rows.map(toRow);
}

export async function garageStats() {
  await requirePlatform("garages");
  const [rows, [archived]] = await Promise.all([
    db.select({ status: garage.status, n: count() }).from(garage).where(isNull(garage.deletedAt)).groupBy(garage.status),
    db.select({ n: count() }).from(garage).where(isNotNull(garage.deletedAt)),
  ]);
  const by = (s: string[]) => rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + r.n, 0);
  return {
    total: by(["pending", "trial", "active", "inactive", "suspended"]),
    active: by(["trial", "active"]),
    pending: by(["pending"]),
    inactive: by(["inactive", "suspended"]),
    archived: archived?.n ?? 0,
  };
}

export async function garageFilterOptions() {
  await requirePlatform("garages");
  const [plans, cities, stored] = await Promise.all([
    db.select({ id: plan.id, name: plan.name }).from(plan).where(isNull(plan.archivedAt)).orderBy(asc(plan.sortOrder)),
    // tenant-scope: console filter: cities of every garage's primary branch
    db
      .selectDistinct({ id: city.id, name: city.name })
      .from(branch)
      .innerJoin(city, eq(branch.cityId, city.id))
      .where(and(eq(branch.isPrimary, true), isNull(branch.deletedAt)))
      .orderBy(asc(city.name)),
    // tenant-scope: console filter: product lines of every live garage
    db
      .select({ id: garage.id, key: garageProduct.productKey })
      .from(garage)
      .leftJoin(garageProduct, eq(garageProduct.garageId, garage.id))
      .where(isNull(garage.deletedAt)),
  ]);
  const byGarage = new Map<string, string[]>();
  for (const r of stored) byGarage.set(r.id, [...(byGarage.get(r.id) ?? []), ...(r.key ? [r.key] : [])]);
  const lines = [...byGarage.values()].map(productLines);
  /** Each line with how many live garages have it. */
  const products = RELEASED_PRODUCTS.map((key) => ({ key, label: productDef(key).label, garages: lines.filter((l) => l.includes(key)).length }));
  return { plans, cities, products };
}

/** Plans a console user can move a garage to (any active plan, public or not). */
export async function plansForConsole() {
  await requirePlatform("garages");
  return db
    .select({
      id: plan.id,
      code: plan.code,
      name: plan.name,
      priceMonthly: plan.priceMonthly,
      priceYearly: plan.priceYearly,
      trialDays: plan.trialDays,
      maxBranches: plan.maxBranches,
      maxStaff: plan.maxStaff,
      maxVehiclesPerMonth: plan.maxVehiclesPerMonth,
      isPublic: plan.isPublic,
    })
    .from(plan)
    .where(eq(plan.isActive, true))
    .orderBy(asc(plan.sortOrder));
}
export type ConsolePlan = Awaited<ReturnType<typeof plansForConsole>>[number];

/** Master services each active plan may offer, for the wizard's service step. */
export async function wizardServiceOptions() {
  await requirePlatform("garages");
  const [all, plans, restricted] = await Promise.all([
    activeMasterServices(db),
    db.select({ id: plan.id }).from(plan).where(eq(plan.isActive, true)),
    db.select({ planId: planService.planId, serviceId: planService.serviceId }).from(planService),
  ]);
  const activeIds = new Set(all.map((s) => s.id));
  const byPlan: Record<string, string[]> = {};
  for (const p of plans) {
    const rows = restricted.filter((r) => r.planId === p.id);
    byPlan[p.id] = rows.length ? rows.map((r) => r.serviceId).filter((id) => activeIds.has(id)) : all.map((s) => s.id);
  }
  return { services: all.map((s) => ({ id: s.id, name: s.name, categoryId: s.categoryId, category: s.category, price: s.price })), byPlan };
}
export type WizardServiceOptions = Awaited<ReturnType<typeof wizardServiceOptions>>;

// ---------- Detail ----------

export async function getGarageHeader(id: string) {
  await requirePlatform("garages");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db
    .select({ id: garage.id, name: garage.name, code: garage.code, status: garage.status, requiresApproval: garage.requiresApproval })
    .from(garage)
    .where(and(eq(garage.id, id), isNull(garage.deletedAt)));
  if (!row) return null;
  const live = await liveSubscription(db, id);
  return { ...row, planId: live?.planId ?? null, planName: live?.planName ?? null, cycle: live?.cycle ?? null, subscriptionStatus: live?.status ?? null };
}
export type GarageHeader = NonNullable<Awaited<ReturnType<typeof getGarageHeader>>>;

export async function getGarageOverview(id: string) {
  await requirePlatform("garages");
  const [g] = await db.select().from(garage).where(and(eq(garage.id, id), isNull(garage.deletedAt)));
  if (!g) return null;
  const [branches, owner, history, brandColor] = await Promise.all([
    db
      .select({
        id: branch.id,
        name: branch.name,
        code: branch.code,
        isPrimary: branch.isPrimary,
        gstin: branch.gstin,
        addressLine1: branch.addressLine1,
        addressLine2: branch.addressLine2,
        pincode: branch.pincode,
        stateId: branch.stateId,
        cityId: branch.cityId,
        phone: branch.phone,
        email: branch.email,
        city: city.name,
        state: state.name,
        status: branch.status,
      })
      .from(branch)
      .leftJoin(city, eq(branch.cityId, city.id))
      .leftJoin(state, eq(branch.stateId, state.id))
      .where(and(eq(branch.garageId, id), isNull(branch.deletedAt)))
      .orderBy(desc(branch.isPrimary), asc(branch.name)),
    db
      .select({ name: staff.name, email: staff.email, phone: staff.phone })
      .from(staff)
      .innerJoin(role, eq(staff.roleId, role.id))
      .where(and(eq(staff.garageId, id), eq(role.key, "garage_admin"), isNull(staff.deletedAt)))
      .orderBy(asc(staff.createdAt))
      .limit(1),
    db
      .select({ id: activityLog.id, action: activityLog.action, summary: activityLog.summary, actor: activityLog.actorLabel, at: activityLog.createdAt })
      .from(activityLog)
      .where(and(eq(activityLog.garageId, id), inArray(activityLog.entityType, ["garage", "garage_subscription"])))
      .orderBy(desc(activityLog.createdAt))
      .limit(20),
    readBrandColor(db, id),
  ]);
  return { garage: g, branches, owner: owner[0] ?? null, history, brandColor };
}

export async function getGarageSubscription(id: string) {
  await requirePlatform("garages");
  const [live, history] = await Promise.all([
    liveSubscription(db, id),
    db
      .select({
        id: garageSubscription.id,
        planName: plan.name,
        cycle: garageSubscription.cycle,
        status: garageSubscription.status,
        price: garageSubscription.price,
        start: garageSubscription.currentPeriodStart,
        end: garageSubscription.currentPeriodEnd,
        cancelledAt: garageSubscription.cancelledAt,
        trialEndsAt: garageSubscription.trialEndsAt,
      })
      .from(garageSubscription)
      .innerJoin(plan, eq(garageSubscription.planId, plan.id))
      .where(eq(garageSubscription.garageId, id))
      .orderBy(desc(garageSubscription.createdAt)),
  ]);
  return { live, history };
}

export async function getGarageUsage(id: string) {
  await requirePlatform("garages");
  const [usage, live] = await Promise.all([garageUsage(db, id), liveSubscription(db, id)]);
  return { usage, live };
}

export async function getGarageServices(id: string) {
  await requirePlatform("garages");
  return db
    .select({
      id: garageService.id,
      name: garageService.name,
      category: garageService.category,
      price: garageService.price,
      minutes: garageService.minutes,
      isActive: garageService.isActive,
      custom: sql<boolean>`${garageService.serviceMasterId} is null`,
    })
    .from(garageService)
    .where(eq(garageService.garageId, id))
    .orderBy(asc(garageService.category), asc(garageService.name));
}

/** Services tab: every Service Master category, its active services, and whether the garage offers it. */
export async function getGarageServiceCategories(id: string) {
  await requirePlatform("garages");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return [];
  return db
    .select({
      id: serviceCategory.id,
      name: serviceCategory.name,
      services: sql<number>`(select count(*) from service_master sm where sm.category_id = "service_category"."id" and sm.status = 'active')`.mapWith(Number),
      // tenant-scope: this garage's exclusions only
      offered: sql<boolean>`not exists (select 1 from garage_service_category_exclusion e where e.category_id = "service_category"."id" and e.garage_id = ${id}::uuid)`,
    })
    .from(serviceCategory)
    .orderBy(asc(serviceCategory.sortOrder), asc(serviceCategory.name));
}

const hasPassword = sql<boolean>`exists (select 1 from ${account} where ${account.userId} = ${staff.userId} and ${account.providerId} = 'credential' and ${account.password} is not null)`;

export async function getGarageTeam(id: string) {
  await requirePlatform("garages");
  return db
    .select({
      id: staff.id,
      name: staff.name,
      code: staff.employeeCode,
      email: staff.email,
      phone: staff.phone,
      roleId: staff.roleId,
      roleKey: role.key,
      roleName: role.name,
      status: staff.status,
      login: sql<"none" | "pending" | "active">`case when ${staff.userId} is null then 'none' when ${hasPassword} then 'active' else 'pending' end`,
    })
    .from(staff)
    .leftJoin(role, eq(staff.roleId, role.id))
    .where(and(eq(staff.garageId, id), isNull(staff.deletedAt)))
    .orderBy(asc(staff.employeeCode));
}

/** The garage's roles, for the console Team editor. */
export async function getGarageRoles(id: string) {
  await requirePlatform("garages");
  return db.select({ id: role.id, name: role.name, key: role.key }).from(role).where(eq(role.garageId, id)).orderBy(asc(role.name));
}
