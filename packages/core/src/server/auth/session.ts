import "server-only";
import { cache } from "react";
import { cacheLife } from "next/cache";
import { connection } from "next/server";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq, gt, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { auth } from "./auth";
import { BRANCH_HEADER, GARAGE_HEADER, isBearerRequest, withoutCookies } from "./bearer";
import { db } from "../db";
import {
  branch,
  garage,
  platformAdmin,
  role,
  session as sessionRow,
  staff,
  supportGrant,
  user,
} from "@bms-carvolf/database/schema";
import { effectiveProducts, type ProductKey } from "@bms-carvolf/config/products";
import { can, garageModules, landingPath, staffPermissions, type Access } from "@bms-carvolf/authorization/access";
import { parseWorkflowSettings } from "../../features/settings/settings-schemas";
import { SUPPORT_STAFF_ID } from "../../lib/support";
import { currentSurface, runAsSurface } from "../surface";
import type { Surface } from "@bms-carvolf/authorization/surface";
import { MFA_SETUP_PATH, sessionPolicy, sessionUsable } from "@bms-carvolf/authorization/session-policy";
import { isModuleKey, PLATFORM_AREAS, type ModuleKey, type PlatformArea, type Right } from "@bms-carvolf/config/modules";

/**
 * Data Access Layer for identity and access. This, not proxy.ts, is the security boundary:
 * every protected page, server action and route handler calls one of the guards below.
 */

export const GARAGE_COOKIE = "cv_garage";
export const BRANCH_COOKIE = "cv_branch";
/**
 * Support mode (Open Garage): the id of the Super Admin's support_grant row, never a garage id.
 * The row decides everything (G2): which garage, until when, and whether it has ended.
 */
export const SUPPORT_COOKIE = "cv_support";

export type AppContext = {
  /** `image`: the profile photo's URL, null when none is uploaded. */
  user: { id: string; name: string; email: string; image?: string | null };
  /** Signed in with a temporary password from CarVolf: only /change-password is open until it's replaced. */
  mustChangePassword: boolean;
  /**
   * This app requires two-step sign-in and the account hasn't set it up: only the set-up page
   * (MFA_SETUP_PATH) is open until it has (G11). Always false where two-step sign-in is off.
   */
  mustSetUpMfa: boolean;
  platform: { role: "super_admin" | "admin"; areas: PlatformArea[] } | null;
  memberships: { garageId: string; garageName: string; garageCode: string }[];
  garage: { id: string; name: string; code: string; status: string } | null;
  staff: { id: string; name: string; roleKey: string | null; roleName: string | null } | null;
  products?: ProductKey[];
  branchProducts?: ProductKey[];
  branches: { id: string; name: string; code: string; isPrimary: boolean }[];
  branch: { id: string; name: string; code: string } | null;
  /** True when `branches` is every active branch of the garage (garage-wide views such as the activity log). */
  seesAllBranches: boolean;
  access: Access | null;
  /** True while a CarVolf Super Admin works inside `garage` from the console (Open Garage). */
  support: boolean;
  /** The support grant in use, while `support` is true: its id and when it ends (ISO time). */
  supportGrant: { id: string; expiresAt: string } | null;
};

export type GarageContext = AppContext & {
  garage: NonNullable<AppContext["garage"]>;
  staff: NonNullable<AppContext["staff"]>;
  branch: NonNullable<AppContext["branch"]>;
  access: Access;
};

const USABLE_GARAGE = ["trial", "active"];
const UUID = /^[0-9a-f-]{36}$/i;

type Assignment = { branchId: string; isHome: boolean };
type ModuleOverrideRow = { moduleKey: string; enabled: boolean };

/**
 * The garage loadContext will open, worked out in SQL by the same rule it applies to the
 * memberships it reads: the preferred garage if the person is active staff there, else their first
 * garage by name (then id). It can only ever name a garage the person is active staff of.
 */
function likelyGarage(userId: string, preferred: string | undefined): SQL {
  const s = alias(staff, "likely_staff");
  const g = alias(garage, "likely_garage");
  // Compared as text, like the JS check in loadContext: any cookie or header value is harmless here.
  const first = preferred ? [sql`${g.id}::text = ${preferred} desc`] : [];
  const pick = db
    .select({ id: s.garageId })
    .from(s)
    .innerJoin(g, eq(g.id, s.garageId))
    .where(and(eq(s.userId, userId), eq(s.status, "active"), isNull(s.deletedAt), isNull(g.deletedAt)))
    .orderBy(...first, asc(g.name), asc(g.id))
    .limit(1);
  return sql`(${pick})`;
}

/**
 * Everything that depends on the garage, in three statements: the person's staff record with its
 * branch assignments (unique per garage: staff_garage_user_uq), the garage's active branches, and
 * what the garage may use (plan modules, overrides, workflow switches). Every row carries the
 * garage id, so loadContext can check which garage a guessed read actually covered.
 *
 * The correlated subselects are written in plain SQL with every column qualified: Drizzle leaves
 * columns unqualified in a query without joins, and an unqualified outer column (garage.id) inside
 * a subselect would bind to the inner table instead. tests/integration/context-one-round.test.ts
 * checks each value comes from the chosen garage.
 */
function garageReads(garageId: string | SQL, userId: string, name: string, supportMode: boolean) {
  return Promise.all([
    supportMode
      ? // Support mode acts with the garage's own Garage Admin role, without a staff record.
        db
          .select({
            garageId: role.garageId,
            id: sql<string>`${SUPPORT_STAFF_ID}`,
            name: sql<string>`${name}`,
            roleKey: role.key,
            roleName: sql<string>`'CarVolf Support'`,
            permissions: role.permissions,
            assigned: sql<Assignment[]>`'[]'::json`,
          })
          .from(role)
          .where(and(eq(role.garageId, garageId), eq(role.key, "garage_admin")))
      : db
          .select({
            garageId: staff.garageId,
            id: staff.id,
            name: staff.name,
            roleKey: role.key,
            roleName: role.name,
            permissions: role.permissions,
            assigned: sql<Assignment[]>`coalesce((select json_agg(json_build_object('branchId', sb.branch_id, 'isHome', sb.is_home)) from staff_branch sb where sb.staff_id = "staff"."id"), '[]'::json)`,
          })
          .from(staff)
          .leftJoin(role, eq(staff.roleId, role.id))
          .where(and(eq(staff.garageId, garageId), eq(staff.userId, userId))),
    db
      .select({ garageId: branch.garageId, id: branch.id, name: branch.name, code: branch.code, isPrimary: branch.isPrimary, inheritProducts: branch.inheritProducts, productKeys: sql<string[]>`coalesce((select json_agg(bp.product_key) from branch_product bp where bp.garage_id = "branch"."garage_id" and bp.branch_id = "branch"."id"), '[]'::json)` })
      .from(branch)
      .where(and(eq(branch.garageId, garageId), eq(branch.status, "active"), isNull(branch.deletedAt)))
      .orderBy(asc(branch.name)),
    db
      .select({
        garageId: garage.id,
        products: sql<string[]>`coalesce((select json_agg(gp.product_key) from garage_product gp where gp.garage_id = "garage"."id" and gp.enabled), '[]'::json)`,
        // A live subscription is trialing, active or past due; at most one per garage (garage_subscription_live_uq).
        planModules: sql<string[]>`coalesce((select json_agg(pm.module_key) from garage_subscription gs inner join plan_module pm on pm.plan_id = gs.plan_id where gs.garage_id = "garage"."id" and gs.status in ('trialing', 'active', 'past_due')), '[]'::json)`,
        overrides: sql<ModuleOverrideRow[]>`coalesce((select json_agg(json_build_object('moduleKey', o.module_key, 'enabled', o.enabled)) from garage_module_override o where o.garage_id = "garage"."id"), '[]'::json)`,
        // One row per garage and key (primary key).
        workflow: sql<unknown>`(select s.value from garage_setting s where s.garage_id = "garage"."id" and s.key = 'workflow')`,
      })
      .from(garage)
      .where(eq(garage.id, garageId)),
  ]);
}

type GarageReads = Awaited<ReturnType<typeof garageReads>>;

/** A guessed read is used only if every row it returned belongs to the garage actually chosen. */
function coversGarage(reads: GarageReads | null, garageId: string): reads is GarageReads {
  if (!reads) return false;
  const [members, branches, usage] = reads;
  return members[0]?.garageId === garageId && usage[0]?.garageId === garageId && branches.every((b) => b.garageId === garageId);
}

/**
 * Validates the session and resolves garage, branch and access on every request.
 * `use cache: private` lets the browser reuse the result for prefetching (stale 60s;
 * sign-out and switching garage/branch refresh it). Development bypasses the private
 * cache because Next can reuse the previous result across requests there. This keeps
 * changes to product access visible on the next request.
 */
async function loadContext(surface: Surface): Promise<AppContext | null> {
  "use cache: private";
  cacheLife({ stale: 60 });
  // A cache function runs outside the request's async context, so the request's surface comes in as
  // an argument (part of the cache key) and is re-entered here for the auth instance and the rules
  // below (packages/core/src/server/surface.ts).
  return runAsSurface(surface, () => loadContextAs(surface));
}

async function loadContextAs(surface: Surface): Promise<AppContext | null> {
  const requestHeaders = await headers();
  // The mobile app (bearer token) is identified by its token alone, and names its garage and branch
  // in headers instead of cookies (src/server/auth/bearer.ts). Either way they are only preferences,
  // checked below against the person's own memberships and branches.
  const bearer = isBearerRequest(requestHeaders);
  const session = await auth.api.getSession({ headers: bearer ? withoutCookies(requestHeaders) : requestHeaders });
  if (!session) return null;
  const { id: userId, name, email } = session.user;
  const cookieStore = await cookies();
  const preference = (cookie: string, header: string) => (bearer ? requestHeaders.get(header) : cookieStore.get(cookie)?.value) ?? undefined;
  // Each app loads only its own authorization context (G3): the garage app never reads console
  // roles, the console never reads garage memberships (it reaches a garage only in support mode).
  // Local development (all) plays both apps and loads both.
  const preferred = preference(GARAGE_COOKIE, GARAGE_HEADER);
  // Support mode exists only outside the garage app and only in a browser; its garage comes from
  // the grant, so it can't be guessed up front.
  const supportCookie = surface !== "garage" && !bearer ? cookieStore.get(SUPPORT_COOKIE)?.value : undefined;
  const guess = surface !== "console" && !supportCookie;

  // One round on the garage app: each round trip to the database costs more than the queries
  // themselves, and this runs on every request. The garage reads start now, for the garage the
  // memberships below will choose (likelyGarage), and are kept only if that guess is confirmed.
  // At most five statements, so one round fits the pool (DB_POOL_MAX, 5 on Vercel).
  // The flags are read from the table, not the session cookie cache, so they clear the moment the
  // password is changed. The session row is read the same way: a revoked session (deleted row)
  // stops working on its next request, and a session another app created is refused.
  const [[admin], memberships, [live], guessed] = await Promise.all([
    surface === "garage"
      ? Promise.resolve([])
      : db
          .select({ role: platformAdmin.role, areas: platformAdmin.areas })
          .from(platformAdmin)
          .where(and(eq(platformAdmin.userId, userId), eq(platformAdmin.status, "active"))),
    surface === "console"
      ? Promise.resolve([])
      : db
          .select({ garageId: garage.id, garageName: garage.name, garageCode: garage.code, garageStatus: garage.status })
          .from(staff)
          .innerJoin(garage, eq(staff.garageId, garage.id))
          .where(and(eq(staff.userId, userId), eq(staff.status, "active"), isNull(staff.deletedAt), isNull(garage.deletedAt)))
          .orderBy(asc(garage.name), asc(garage.id)),
    db
      .select({
        app: sessionRow.app,
        createdAt: sessionRow.createdAt,
        expiresAt: sessionRow.expiresAt,
        image: user.image,
        mustChangePassword: user.mustChangePassword,
        twoFactorEnabled: user.twoFactorEnabled,
      })
      .from(sessionRow)
      .innerJoin(user, eq(user.id, sessionRow.userId))
      .where(and(eq(sessionRow.id, session.session.id), eq(sessionRow.userId, userId))),
    guess ? garageReads(likelyGarage(userId, preferred), userId, name, false) : Promise.resolve(null),
  ]);
  if (!sessionUsable(sessionPolicy(surface), live)) return null;

  const base: AppContext = {
    // The photo is read from the table too, so a new or removed one shows at once.
    user: { id: userId, name, email, image: live?.image ?? null },
    mustChangePassword: live?.mustChangePassword ?? false,
    // Read from the table, like the password flag, so finishing set-up opens the app at once.
    mustSetUpMfa: sessionPolicy(surface).mfa === "required" && !(live?.twoFactorEnabled ?? false),
    platform: admin
      ? {
          role: admin.role,
          areas: admin.role === "super_admin" ? PLATFORM_AREAS.map((a) => a.key) : (admin.areas as PlatformArea[]),
        }
      : null,
    memberships: memberships.map(({ garageId, garageName, garageCode }) => ({ garageId, garageName, garageCode })),
    garage: null,
    staff: null,
    branches: [],
    branch: null,
    seesAllBranches: false,
    access: null,
    support: false,
    supportGrant: null,
  };

  // Support mode outranks the person's own garages, and only a Super Admin can be in it. The
  // cookie names a support grant; the grant must be this person's, still open and unexpired (by the
  // database clock), and the admin row is re-read on every request, so demotion ends it too (G2).
  // Browser only: a bearer request never enters support mode.
  const grantId = admin?.role === "super_admin" ? supportCookie : undefined;
  const [supported] =
    grantId && UUID.test(grantId)
      ? await db
          .select({ garageId: garage.id, garageName: garage.name, garageCode: garage.code, garageStatus: garage.status, grantId: supportGrant.id, expiresAt: supportGrant.expiresAt })
          .from(supportGrant)
          .innerJoin(garage, eq(garage.id, supportGrant.garageId))
          .where(
            and(
              eq(supportGrant.id, grantId),
              eq(supportGrant.adminUserId, userId),
              isNull(supportGrant.endedAt),
              gt(supportGrant.expiresAt, sql`now()`),
              isNull(garage.deletedAt),
            ),
          )
      : [];
  const active = supported ?? memberships.find((m) => m.garageId === preferred) ?? memberships[0];
  if (!active) return base;

  // The guess holds unless the memberships changed between the statements (or support mode is on):
  // then read again for the garage actually chosen, as a second round.
  const [[member], allBranches, [usage]] =
    !supported && coversGarage(guessed, active.garageId) ? guessed : await garageReads(active.garageId, userId, name, Boolean(supported));
  if (!member) return base;
  const assigned = member.assigned;
  const garageBranches = allBranches.map((b) => ({ id: b.id, name: b.name, code: b.code, isPrimary: b.isPrimary }));
  // Garage Admins and staff without explicit assignments see every branch.
  const branches =
    member.roleKey === "garage_admin" || assigned.length === 0
      ? garageBranches
      : garageBranches.filter((b) => assigned.some((a) => a.branchId === b.id));
  const preferredBranch = preference(BRANCH_COOKIE, BRANCH_HEADER);
  const home = assigned.find((a) => a.isHome)?.branchId;
  const activeBranch =
    branches.find((b) => b.id === preferredBranch) ??
    branches.find((b) => b.id === home) ??
    branches.find((b) => b.isPrimary) ??
    branches[0];

  const products = effectiveProducts(usage?.products ?? [], null);
  const productBranch = allBranches.find((b) => b.id === activeBranch?.id);
  const branchProducts = productBranch ? effectiveProducts(products, productBranch.inheritProducts ? null : productBranch.productKeys) : [];
  return {
    ...base,
    products,
    branchProducts,
    garage: { id: active.garageId, name: active.garageName, code: active.garageCode, status: active.garageStatus },
    staff: { id: member.id, name: member.name, roleKey: member.roleKey, roleName: member.roleName },
    branches,
    branch: activeBranch ? { id: activeBranch.id, name: activeBranch.name, code: activeBranch.code } : null,
    seesAllBranches: branches.length === garageBranches.length,
    access: {
      modules: garageModules(usage?.planModules ?? [], usage?.overrides ?? [], parseWorkflowSettings(usage?.workflow ?? undefined), branchProducts),
      permissions: staffPermissions(member.permissions),
    },
    support: Boolean(supported),
    supportGrant: supported ? { id: supported.grantId, expiresAt: supported.expiresAt.toISOString() } : null,
  };
}

export const getContext = cache(async () => {
  const surface = currentSurface();
  if (process.env.NODE_ENV !== "development") return loadContext(surface);
  // Outside the private cache, Next reports the clock reads in the session check unless this comes first.
  await connection();
  return loadContextAs(surface);
});

export const CHANGE_PASSWORD_PATH = "/change-password";

/**
 * The page for someone signed in to the console without an active console admin record (it was
 * disabled after they signed in). Null when this app is theirs. The garage app needs no check
 * here: its context never holds console roles, and without a garage the guards send people to
 * /no-access.
 */
function wrongSurface(ctx: AppContext): string | null {
  if (currentSurface() === "console" && !ctx.platform) return "/no-access?reason=garage-account";
  return null;
}

/** Where a signed-in user lands. */
export function homeFor(ctx: AppContext): string {
  const wrong = wrongSurface(ctx);
  if (wrong) return wrong;
  if (ctx.mustChangePassword) return CHANGE_PASSWORD_PATH;
  if (ctx.mustSetUpMfa) return MFA_SETUP_PATH;
  // The console opens on its overview; a garage opens there only in support mode.
  if (currentSurface() === "console" && !ctx.support) return "/admin";
  if (ctx.garage) return landingPath(ctx.access) ?? (ctx.platform ? "/admin" : "/no-access?reason=setup");
  if (ctx.platform) return "/admin";
  return "/no-access";
}

/** Signed in, and not still on a temporary password. Every page guard below starts here. */
export async function requireUser(): Promise<AppContext> {
  const ctx = await getContext();
  if (!ctx) redirect("/login");
  const wrong = wrongSurface(ctx);
  if (wrong) redirect(wrong);
  if (ctx.mustChangePassword) redirect(CHANGE_PASSWORD_PATH);
  if (ctx.mustSetUpMfa) redirect(MFA_SETUP_PATH);
  return ctx;
}

/** Garage app pages: a usable garage, a staff record and an active branch. */
export async function requireGarage(): Promise<GarageContext> {
  const ctx = await requireUser();
  // On the console, garage pages open only in CarVolf support mode.
  if (currentSurface() === "console" && !ctx.support) redirect("/admin");
  if (!ctx.garage) redirect(ctx.platform ? "/admin" : "/no-access");
  // CarVolf support can open a suspended or pending garage to fix it.
  if (!ctx.support && !USABLE_GARAGE.includes(ctx.garage.status)) redirect("/no-access?reason=garage");
  if (!ctx.staff || !ctx.branch || !ctx.access) redirect("/no-access?reason=setup");
  return ctx as GarageContext;
}

/** Page guard: the module must be enabled for the garage and the role must hold the right. */
export async function requireModule(module: ModuleKey, right: Right = "view"): Promise<GarageContext> {
  const ctx = await requireGarage();
  if (!can(ctx.access, module, right)) redirect(`/no-access?module=${module}`);
  return ctx;
}

export class ForbiddenError extends Error {
  constructor(message = "You don't have permission to do that.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

const TEMPORARY_PASSWORD = "Choose your own password first. Your temporary password only opens Change Password.";
const MFA_FIRST = "Set up two-step sign-in first. Until then, your account only opens that page.";

/** Server actions and route handlers that need a usable garage but no particular module: throw instead of redirecting. */
export async function assertGarage(): Promise<GarageContext> {
  const ctx = await getContext();
  if (ctx && wrongSurface(ctx)) throw new ForbiddenError();
  if (ctx && currentSurface() === "console" && !ctx.support) throw new ForbiddenError();
  if (ctx?.mustChangePassword) throw new ForbiddenError(TEMPORARY_PASSWORD);
  if (ctx?.mustSetUpMfa) throw new ForbiddenError(MFA_FIRST);
  if (!ctx?.garage || !ctx.staff || !ctx.branch || !ctx.access || (!ctx.support && !USABLE_GARAGE.includes(ctx.garage.status))) {
    throw new ForbiddenError();
  }
  return ctx as GarageContext;
}

/** Server actions and route handlers: throw instead of redirecting. */
export async function assertCan(module: ModuleKey, right: Right): Promise<GarageContext> {
  const ctx = await assertGarage();
  if (!can(ctx.access, module, right)) throw new ForbiddenError();
  return ctx;
}

/** Platform console: Super Admins see everything; Admins only their areas. */
export async function requirePlatform(area?: PlatformArea): Promise<AppContext & { platform: NonNullable<AppContext["platform"]> }> {
  // The garage app doesn't serve the console at all.
  if (currentSurface() === "garage") notFound();
  const ctx = await requireUser();
  if (!ctx.platform) redirect(homeFor(ctx));
  if (area && !ctx.platform.areas.includes(area)) redirect("/admin");
  return ctx as AppContext & { platform: NonNullable<AppContext["platform"]> };
}

export type PlatformContext = AppContext & { platform: NonNullable<AppContext["platform"]> };

/** Console server actions and route handlers: throw instead of redirecting. */
export async function assertPlatform(area?: PlatformArea, opts: { superAdmin?: boolean } = {}): Promise<PlatformContext> {
  if (currentSurface() === "garage") throw new ForbiddenError();
  const ctx = await getContext();
  if (ctx?.mustChangePassword) throw new ForbiddenError(TEMPORARY_PASSWORD);
  if (ctx?.mustSetUpMfa) throw new ForbiddenError(MFA_FIRST);
  if (!ctx?.platform) throw new ForbiddenError();
  if (area && !ctx.platform.areas.includes(area)) throw new ForbiddenError();
  if (opts.superAdmin && ctx.platform.role !== "super_admin") throw new ForbiddenError("Only a Super Admin can do that.");
  return ctx as PlatformContext;
}

export function isModule(value: string): value is ModuleKey {
  return isModuleKey(value);
}
