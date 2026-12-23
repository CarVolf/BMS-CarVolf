import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  branch,
  city,
  garage,
  garageProduct,
  garageService,
  garageServiceCategoryExclusion,
  garageSubscription,
  plan,
  planService,
  platformAdmin,
  role,
  serviceCategory,
  serviceMaster,
  staff,
  staffBranch,
  state,
  taxRate,
  verification,
} from "@bms-carvolf/database/schema";
import type { Db } from "../../server/db";
import { countsTowardStaffLimit } from "../staff/plan-count";
import { taxDefaults } from "./console-settings/store";
import type { DbOrTx, Tx } from "../../server/db/types";
import { allocateNumber } from "../../server/db/sequence";
import { logPlatformActivity } from "../../server/platform-audit";
import { copyMasterItems } from "../../server/inventory/master-import";
import type { PlatformContext } from "../../server/auth/session";
import { defaultGarageCode } from "../../lib/numbering";
import { roleTemplatesFor } from "@bms-carvolf/config/role-templates";
import { hashInviteToken, INVITE_TTL_MS, inviteIdentifier, newInviteToken } from "../staff/invite-token";
import { limitBreaches, periodEnd, periodPrice, trialEnd } from "../subscription/rules";
import type { ProvisionValues } from "./garages/schemas";
import { newGarageLinesError } from "./products/schemas";

/*
 * Garage provisioning: everything a new tenant needs, created by the console in ONE transaction.
 *
 * Logins are the exception. Better Auth creates users through its own adapter (its own
 * connection), so user rows can't join our transaction. The flow is therefore:
 *   1. prepareLogins: find users by email, refuse logins we may not touch, then create the
 *      missing users (no password; nobody can sign in as them yet).
 *   2. provisionGarage: one transaction for the garage, branch, roles, staff (linked to those
 *      users), subscription, services, tax rates, the one-time set-password tokens and the audit row.
 *   3. If step 2 fails, rollbackLogins deletes only the users step 1 created that nothing links to.
 * Worst case (the process dies between 2 failing and 3) leaves a password-less user with no staff
 * record: it can't sign in, holds no data, and is reused by email on the next attempt.
 */

export class ProvisionError extends Error {
  constructor(
    message: string,
    readonly fieldErrors: Record<string, string[]> = {},
  ) {
    super(message);
    this.name = "ProvisionError";
  }
}

/** The slice of Better Auth's internal adapter provisioning needs (injected so tests can fake it). */
export type LoginDirectory = {
  findByEmail(email: string): Promise<{ id: string; hasPassword: boolean } | null>;
  create(input: { email: string; name: string }): Promise<{ id: string }>;
  remove(userId: string): Promise<void>;
};

export type LoginPerson = { field: string; name: string; email: string };
export type PreparedLogin = { email: string; userId: string; created: boolean; issueToken: boolean };

/** People in the input who get a login: the owner always, members when they have an email. */
export function loginPeople(input: ProvisionValues): LoginPerson[] {
  const people: LoginPerson[] = [{ field: "team.owner.email", name: input.team.owner.name, email: input.team.owner.email }];
  input.team.members.forEach((m, i) => {
    if (m.email) people.push({ field: `team.members.${i}.email`, name: m.name, email: m.email });
  });
  return people;
}

/** Step 1, outside the transaction. Returns field errors instead of logins when one can't be used. */
export async function prepareLogins(
  conn: DbOrTx,
  directory: LoginDirectory,
  people: LoginPerson[],
): Promise<{ ok: true; logins: PreparedLogin[] } | { ok: false; message: string; fieldErrors: Record<string, string[]> }> {
  const found: Awaited<ReturnType<LoginDirectory["findByEmail"]>>[] = [];
  for (const p of people) found.push(await directory.findByEmail(p.email));
  const fieldErrors: Record<string, string[]> = {};
  for (const [i, user] of found.entries()) {
    if (!user || user.hasPassword) continue;
    // A user without a password who already belongs to a garage or to CarVolf has a pending
    // invite there; issuing a new link here would silently break theirs.
    // tenant-scope: an unused invite in any garage blocks reusing the login
    const [elsewhere] = await conn.select({ id: staff.id }).from(staff).where(and(eq(staff.userId, user.id), isNull(staff.deletedAt))).limit(1);
    const [admin] = await conn.select({ id: platformAdmin.id }).from(platformAdmin).where(eq(platformAdmin.userId, user.id));
    if (elsewhere || admin) fieldErrors[people[i]!.field] = ["This email has an unused invite elsewhere. Ask them to set that password first, or use another email."];
  }
  if (Object.keys(fieldErrors).length) return { ok: false, message: "Check the highlighted fields.", fieldErrors };

  const logins: PreparedLogin[] = [];
  try {
    for (const [i, p] of people.entries()) {
      const user = found[i];
      if (user) {
        logins.push({ email: p.email, userId: user.id, created: false, issueToken: !user.hasPassword });
      } else {
        const created = await directory.create({ email: p.email, name: p.name });
        logins.push({ email: p.email, userId: created.id, created: true, issueToken: true });
      }
    }
  } catch (err) {
    await rollbackLogins(conn, directory, logins);
    throw err;
  }
  return { ok: true, logins };
}

/** Step 3: remove users that prepareLogins created and nothing references. Best effort. */
export async function rollbackLogins(conn: DbOrTx, directory: LoginDirectory, logins: PreparedLogin[]) {
  for (const l of logins) {
    if (!l.created) continue;
    try {
      // tenant-scope: rollback: is the login linked to any garage
      const [linked] = await conn.select({ id: staff.id }).from(staff).where(eq(staff.userId, l.userId)).limit(1);
      const [admin] = await conn.select({ id: platformAdmin.id }).from(platformAdmin).where(eq(platformAdmin.userId, l.userId));
      if (!linked && !admin) await directory.remove(l.userId);
    } catch (err) {
      console.error("provision: could not remove an unused user after a failed create", { userId: l.userId, err });
    }
  }
}

export type ProvisionedInvite = { staffId: string; name: string; email: string; roleName: string; userId: string; token: string | null };
export type ProvisionResult = { garageId: string; code: string; name: string; status: "pending" | "trial" | "active"; invites: ProvisionedInvite[] };

// Default tax rates, as in the seed. GST after the Sept 2025 rationalisation; garages confirm with their CA.

/** Every active master service with its category, in catalogue order. */
export async function activeMasterServices(conn: DbOrTx) {
  return conn
    .select({
      id: serviceMaster.id,
      name: serviceMaster.name,
      categoryId: serviceCategory.id,
      category: serviceCategory.name,
      price: serviceMaster.defaultPrice,
      minutes: serviceMaster.defaultMinutes,
      sac: serviceMaster.sacCode,
      taxRate: serviceMaster.taxRate,
    })
    .from(serviceMaster)
    .innerJoin(serviceCategory, eq(serviceMaster.categoryId, serviceCategory.id))
    .where(eq(serviceMaster.status, "active"))
    .orderBy(asc(serviceCategory.sortOrder), asc(serviceMaster.sortOrder), asc(serviceMaster.name));
}

/** Master services a plan may offer: its plan_service rows when it has any, else every active master service. */
export async function servicesForPlan(conn: DbOrTx, planId: string) {
  // Sequential: conn is often a transaction.
  const restricted = await conn.select({ id: planService.serviceId }).from(planService).where(eq(planService.planId, planId));
  const rows = await activeMasterServices(conn);
  if (restricted.length === 0) return rows;
  const allowed = new Set(restricted.map((r) => r.id));
  return rows.filter((r) => allowed.has(r.id));
}

/** Next CVG### after the highest default-style code in use. Call with the code lock held. */
async function nextDefaultCode(tx: Tx): Promise<string> {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(max(substring(${garage.code} from '^CVG([0-9]+)$')::int), 0) + 1`.mapWith(Number) })
    .from(garage);
  return defaultGarageCode(row!.n);
}

/** Step 2: the whole tenant in the caller's transaction. Throws ProvisionError with field errors. */
export async function provisionGarage(tx: Tx, ctx: PlatformContext, input: ProvisionValues, logins: PreparedLogin[] = []): Promise<ProvisionResult> {
  const { basic, team, plan: planStep, preferences } = input;
  const errors: Record<string, string[]> = {};

  // Serialise garage creation so two creates can't pick the same default code.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('carvolf:garage_code'))`);

  const [st] = await tx.select({ id: state.id, gstCode: state.gstCode }).from(state).where(eq(state.id, basic.stateId));
  if (!st) errors["basic.stateId"] = ["Choose a state from the list."];
  let cityName: string | null = null;
  if (basic.cityId) {
    const [c] = await tx.select({ name: city.name }).from(city).where(and(eq(city.id, basic.cityId), eq(city.stateId, basic.stateId)));
    if (!c) errors["basic.cityId"] = ["Choose a city in the selected state."];
    cityName = c?.name ?? null;
  }
  if (st && basic.gstin && basic.gstin.slice(0, 2) !== st.gstCode) {
    errors["basic.gstin"] = [`This GSTIN is registered in another state. GSTINs in this state start with ${st.gstCode}.`];
  }
  let code = basic.code;
  if (code) {
    const [taken] = await tx.select({ id: garage.id }).from(garage).where(eq(garage.code, code));
    if (taken) errors["basic.code"] = ["This garage code is already used. Choose another or leave it empty."];
  } else {
    code = await nextDefaultCode(tx);
  }

  const [p] = await tx.select().from(plan).where(and(eq(plan.id, planStep.planId), eq(plan.isActive, true)));
  if (!p) errors["plan.planId"] = ["This plan is no longer available. Choose another."];
  // The owner and other Garage Admins don't count toward the plan's staff limit.
  const headcount = team.members.filter((m) => countsTowardStaffLimit(m.roleKey)).length;
  if (p && limitBreaches({ branches: 1, staff: headcount, vehicles: 0, customers: 0, vehiclesThisMonth: 0, jobSheetsThisMonth: 0 }, p).length) {
    errors["team.members"] = [`${p.name} allows ${p.maxStaff} staff besides Garage Admins. Remove someone or choose a larger plan.`];
  }
  const products = [...new Set(planStep.products)];
  const linesError = newGarageLinesError(products, ctx.platform.role === "super_admin");
  if (linesError) errors["plan.products"] = [linesError];
  // Every service the plan offers in the ticked categories (all of them when none are sent).
  // Unticked categories are stored so the Service Master sync (garage-sync.ts) never adds them.
  const offered = p ? await servicesForPlan(tx, p.id) : [];
  const offeredCategories = [...new Set(offered.map((s) => s.categoryId))];
  const ticked = new Set(planStep.categoryIds ?? offeredCategories);
  if (p && [...ticked].some((id) => !offeredCategories.includes(id))) {
    errors["plan.categoryIds"] = ["Some ticked categories aren't offered on this plan. Review the list."];
  } else if (p && offeredCategories.length > 0 && ticked.size === 0) {
    errors["plan.categoryIds"] = ["Tick at least one service category."];
  }
  const excludedCategories = offeredCategories.filter((id) => !ticked.has(id));

  const missingLogin = loginPeople(input).find((person) => !logins.some((l) => l.email === person.email));
  if (missingLogin) throw new Error(`provisionGarage: no prepared login for ${missingLogin.field}`);
  if (Object.keys(errors).length) throw new ProvisionError("Check the highlighted fields.", errors);

  const now = new Date();
  const trial = planStep.startTrial && p!.trialDays > 0;
  const status = preferences.requiresApproval ? "pending" : trial ? "trial" : "active";

  const [g] = await tx
    .insert(garage)
    .values({
      code: code!,
      name: basic.name,
      type: basic.type,
      status,
      gstin: basic.gstin ?? null,
      phone: basic.phone,
      email: basic.email ?? null,
      requiresApproval: preferences.requiresApproval,
      approvedAt: preferences.requiresApproval ? null : now,
      approvedBy: preferences.requiresApproval ? null : ctx.user.id,
    })
    .returning({ id: garage.id });
  const garageId = g!.id;
  await tx.insert(garageProduct).values(products.map((productKey) => ({ garageId, productKey, updatedBy: ctx.user.id })));

  const [main] = await tx
    .insert(branch)
    .values({
      garageId,
      code: "MAIN",
      name: cityName ? `Main Branch · ${cityName}` : "Main Branch",
      isPrimary: true,
      gstin: basic.gstin ?? null,
      addressLine1: basic.addressLine1,
      addressLine2: basic.addressLine2 ?? null,
      stateId: basic.stateId,
      cityId: basic.cityId ?? null,
      pincode: basic.pincode ?? null,
      phone: basic.phone,
      email: basic.email ?? null,
    })
    .returning({ id: branch.id });

  const roles = await tx
    .insert(role)
    .values(roleTemplatesFor(products).map((t) => ({ garageId, key: t.key, name: t.name, description: t.description, isSystem: true, permissions: t.permissions })))
    .returning({ id: role.id, key: role.key, name: role.name });
  const roleByKey = new Map(roles.map((r) => [r.key, r]));

  const userByEmail = new Map(logins.map((l) => [l.email, l]));
  const people = [
    { name: team.owner.name, email: team.owner.email, phone: team.owner.phone, roleKey: "garage_admin", designation: "Owner" },
    ...team.members.map((m) => ({ name: m.name, email: m.email, phone: m.phone, roleKey: m.roleKey, designation: null as string | null })),
  ];
  const invites: ProvisionedInvite[] = [];
  for (const person of people) {
    const r = roleByKey.get(person.roleKey)!;
    const login = person.email ? userByEmail.get(person.email) : undefined;
    const employeeCode = await allocateNumber(tx, { garageId, garageCode: code!, kind: "employee" });
    const [s] = await tx
      .insert(staff)
      .values({
        garageId,
        userId: login?.userId ?? null,
        roleId: r.id,
        employeeCode,
        name: person.name,
        email: person.email ?? null,
        phone: person.phone ?? null,
        designation: person.designation,
        joiningDate: now.toISOString().slice(0, 10),
      })
      .returning({ id: staff.id });
    await tx.insert(staffBranch).values({ staffId: s!.id, branchId: main!.id, isHome: true });
    if (!login) continue;
    let token: string | null = null;
    if (login.issueToken) {
      token = newInviteToken();
      await tx.delete(verification).where(eq(verification.identifier, inviteIdentifier(login.userId)));
      await tx.insert(verification).values({
        id: randomUUID(),
        identifier: inviteIdentifier(login.userId),
        value: hashInviteToken(token),
        expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
      });
    }
    invites.push({ staffId: s!.id, name: person.name, email: person.email!, roleName: r.name, userId: login.userId, token });
  }

  const trialEndsAt = trial ? trialEnd(now, p!.trialDays) : null;
  await tx.insert(garageSubscription).values({
    garageId,
    planId: p!.id,
    cycle: planStep.cycle,
    status: trial ? "trialing" : "active",
    price: periodPrice(p!, planStep.cycle),
    trialEndsAt,
    currentPeriodStart: now,
    currentPeriodEnd: trialEndsAt ?? periodEnd(now, planStep.cycle),
  });

  const services = offered.filter((s) => ticked.has(s.categoryId));
  if (excludedCategories.length) {
    await tx.insert(garageServiceCategoryExclusion).values(excludedCategories.map((categoryId) => ({ garageId, categoryId })));
  }
  if (services.length) {
    await tx.insert(garageService).values(
      services.map((s) => ({ garageId, serviceMasterId: s.id, name: s.name, category: s.category, sacCode: s.sac, price: s.price, minutes: s.minutes, taxRate: s.taxRate })),
    );
  }
  // Console Settings → Default Tax Rates.
  await tx.insert(taxRate).values((await taxDefaults(tx)).map((t) => ({ garageId, ...t })));
  // Every active CarVolf Inventory Master item, as the garage's own parts (stock 0, MRP as price).
  const starter = await copyMasterItems(tx, garageId, null);

  await logPlatformActivity(tx, ctx, garageId, {
    action: "create",
    entityType: "garage",
    entityId: garageId,
    summary: `Created ${basic.name} (${code}) on ${p!.name}, ${status === "pending" ? "waiting for approval" : status}`,
    after: { code, status, planId: p!.id, plan: p!.name, cycle: planStep.cycle, trial, staff: headcount, services: services.length, excludedCategories, products, parts: starter.added.length },
  });

  return { garageId, code: code!, name: basic.name, status, invites };
}

const isUniqueViolation = (err: unknown, constraint: string) => {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const c = e?.cause ?? e;
  return c?.code === "23505" && (c.constraint ?? "").includes(constraint);
};

/** Steps 1–3 together. The console action and the integration tests call this. */
export async function createGarage(
  conn: Db,
  ctx: PlatformContext,
  input: ProvisionValues,
  directory: LoginDirectory,
): Promise<{ ok: true; result: ProvisionResult } | { ok: false; message: string; fieldErrors?: Record<string, string[]> }> {
  const prepared = await prepareLogins(conn, directory, loginPeople(input));
  if (!prepared.ok) return prepared;
  try {
    const result = await conn.transaction((tx) => provisionGarage(tx, ctx, input, prepared.logins));
    return { ok: true, result };
  } catch (err) {
    await rollbackLogins(conn, directory, prepared.logins);
    if (err instanceof ProvisionError) return { ok: false, message: err.message, fieldErrors: err.fieldErrors };
    if (isUniqueViolation(err, "garage_code")) return { ok: false, message: "Check the highlighted fields.", fieldErrors: { "basic.code": ["This garage code is already used."] } };
    throw err;
  }
}

/** Helper for detail screens: the garage's live staff with login emails, used for invite resends. */
export async function ownerStaff(conn: DbOrTx, garageId: string) {
  const [row] = await conn
    .select({ id: staff.id, name: staff.name, email: staff.email, userId: staff.userId })
    .from(staff)
    .innerJoin(role, eq(staff.roleId, role.id))
    .where(and(eq(staff.garageId, garageId), eq(role.key, "garage_admin"), isNull(staff.deletedAt), inArray(staff.status, ["active", "invited"])))
    .orderBy(staff.createdAt)
    .limit(1);
  return row ?? null;
}
