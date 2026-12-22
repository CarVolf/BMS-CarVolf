import "server-only";
import { cache } from "react";
import { cacheLife } from "next/cache";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { auth } from "./auth";
import { BRANCH_HEADER, GARAGE_HEADER, isBearerRequest, withoutCookies } from "./bearer";
import { db } from "@/server/db";
import {
  branch,
  garage,
  garageModuleOverride,
  garageProduct,
  garageSetting,
  garageSubscription,
  planModule,
  platformAdmin,
  role,
  session as sessionRow,
  staff,
  staffBranch,
  supportGrant,
  user,
} from "@bms-carvolf/database/schema";
import { can, garageModules, landingPath, staffPermissions, type Access } from "@bms-carvolf/authorization/access";
import { parseWorkflowSettings } from "@/features/settings/settings-schemas";
import { SUPPORT_STAFF_ID } from "@/lib/support";
import { appSurface } from "@bms-carvolf/authorization/surface";
import { MFA_SETUP_PATH, sessionPolicy, sessionUsable } from "@bms-carvolf/authorization/session-policy";
import { isModuleKey, PLATFORM_AREAS, type ModuleKey, type PlatformArea, type Right } from "@bms-carvolf/config/modules";
import { branchLines, productLines, type ProductKey } from "@bms-carvolf/config/products";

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
  user: { id: string; name: string; email: string };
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
  /** `products`: the lines each branch uses. */
  branches: { id: string; name: string; code: string; isPrimary: boolean; products: ProductKey[] }[];
  branch: { id: string; name: string; code: string } | null;
  access: Access | null;
  /** The garage's product lines, and every module it uses at any branch (`access.modules` is for the current branch only). */
  products: ProductKey[];
  garageModules: ModuleKey[];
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

const LIVE_SUBSCRIPTION = ["trialing", "active", "past_due"] as const;
const USABLE_GARAGE = ["trial", "active"];

/** A branch's stored product lines (branch_product), read with the branch. */
const branchProducts = sql<string[]>`coalesce((select json_agg(bp.product_key) from branch_product bp where bp.branch_id = "branch"."id"), '[]'::json)`;

/**
 * Validates the session and resolves garage, branch and access on every request.
 * `use cache: private` lets the browser reuse the result for prefetching (stale 60s;
 * sign-out and switching garage/branch refresh it). Never stored in a server cache in
 * production; in development it is keyed by the request's cookies and headers, so two bearer
 * tokens never share a result. Returns plain data only, never the session token.
 */
async function loadContext(): Promise<AppContext | null> {
  "use cache: private";
  cacheLife({ stale: 60 });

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
  const surface = appSurface();

  // Two parallel rounds instead of eight sequential queries: this runs on every request, and
  // each round trip to the database costs more than the queries themselves.
  // The flag is read from the table, not the session cookie cache, so it clears the moment
  // the password is changed. The session row is read the same way: a revoked session (deleted
  // row) stops working on its next request, and a session another app created is refused.
  const [[admin], memberships, [flags], [live]] = await Promise.all([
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
          .orderBy(asc(garage.name)),
    db.select({ mustChangePassword: user.mustChangePassword, twoFactorEnabled: user.twoFactorEnabled }).from(user).where(eq(user.id, userId)),
    db
      .select({ app: sessionRow.app, createdAt: sessionRow.createdAt, expiresAt: sessionRow.expiresAt })
      .from(sessionRow)
      .where(eq(sessionRow.id, session.session.id)),
  ]);
  if (!sessionUsable(sessionPolicy(surface), live)) return null;

  const base: AppContext = {
    user: { id: userId, name, email },
    mustChangePassword: flags?.mustChangePassword ?? false,
    // Read from the table, like the password flag, so finishing set-up opens the app at once.
    mustSetUpMfa: sessionPolicy(surface).mfa === "required" && !(flags?.twoFactorEnabled ?? false),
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
    access: null,
    products: [],
    garageModules: [],
    support: false,
    supportGrant: null,
  };

  // Support mode outranks the person's own garages, and only a Super Admin can be in it. The
  // cookie names a support grant; the grant must be this person's, still open and unexpired (by the
  // database clock), and the admin row is re-read on every request, so demotion ends it too (G2).
  // Browser only: a bearer request never enters support mode.
  const grantId = admin?.role === "super_admin" && !bearer ? cookieStore.get(SUPPORT_COOKIE)?.value : undefined;
  const [supported] =
    grantId && /^[0-9a-f-]{36}$/i.test(grantId)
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
  const preferred = preference(GARAGE_COOKIE, GARAGE_HEADER);
  const active = supported ?? memberships.find((m) => m.garageId === preferred) ?? memberships[0];
  if (!active) return base;

  // The person's staff record in this garage is unique (staff_garage_user_uq), so branch
  // assignments are read through it in the same round as everything else.
  const [[member], allBranches, assigned, planModuleRows, overrides, productRows, [workflowRow]] = await Promise.all([
    supported
      ? // Support mode acts with the garage's own Garage Admin role, without a staff record.
        db
          .select({ id: sql<string>`${SUPPORT_STAFF_ID}`, name: sql<string>`${name}`, roleKey: role.key, roleName: sql<string>`'CarVolf Support'`, permissions: role.permissions })
          .from(role)
          .where(and(eq(role.garageId, active.garageId), eq(role.key, "garage_admin")))
      : db
          .select({ id: staff.id, name: staff.name, roleKey: role.key, roleName: role.name, permissions: role.permissions })
          .from(staff)
          .leftJoin(role, eq(staff.roleId, role.id))
          .where(and(eq(staff.garageId, active.garageId), eq(staff.userId, userId))),
    db
      .select({ id: branch.id, name: branch.name, code: branch.code, isPrimary: branch.isPrimary, products: branchProducts })
      .from(branch)
      .where(and(eq(branch.garageId, active.garageId), eq(branch.status, "active"), isNull(branch.deletedAt)))
      .orderBy(asc(branch.name)),
    db
      .select({ branchId: staffBranch.branchId, isHome: staffBranch.isHome })
      .from(staffBranch)
      .innerJoin(staff, eq(staff.id, staffBranch.staffId))
      .where(and(eq(staff.garageId, active.garageId), eq(staff.userId, supported ? "" : userId))),
    // At most one live subscription per garage (garage_subscription_live_uq).
    db
      .select({ key: planModule.moduleKey })
      .from(garageSubscription)
      .innerJoin(planModule, eq(planModule.planId, garageSubscription.planId))
      .where(and(eq(garageSubscription.garageId, active.garageId), inArray(garageSubscription.status, [...LIVE_SUBSCRIPTION]))),
    db
      .select({ moduleKey: garageModuleOverride.moduleKey, enabled: garageModuleOverride.enabled })
      .from(garageModuleOverride)
      .where(eq(garageModuleOverride.garageId, active.garageId)),
    db.select({ key: garageProduct.productKey }).from(garageProduct).where(eq(garageProduct.garageId, active.garageId)),
    db
      .select({ value: garageSetting.value })
      .from(garageSetting)
      .where(and(eq(garageSetting.garageId, active.garageId), eq(garageSetting.key, "workflow"))),
  ]);
  if (!member) return base;
  const products = productLines(productRows.map((r) => r.key));
  const garageBranches = allBranches.map((b) => ({ ...b, products: branchLines(products, b.products) }));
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

  const sources = { planModules: planModuleRows.map((r) => r.key), overrides, products: productRows.map((r) => r.key), workflow: parseWorkflowSettings(workflowRow?.value) };

  return {
    ...base,
    garage: { id: active.garageId, name: active.garageName, code: active.garageCode, status: active.garageStatus },
    staff: { id: member.id, name: member.name, roleKey: member.roleKey, roleName: member.roleName },
    branches,
    branch: activeBranch ? { id: activeBranch.id, name: activeBranch.name, code: activeBranch.code } : null,
    access: {
      modules: garageModules({ ...sources, branchProducts: allBranches.find((b) => b.id === activeBranch?.id)?.products ?? [] }),
      permissions: staffPermissions(member.permissions),
    },
    products,
    garageModules: garageModules({ ...sources, branchProducts: [] }),
    support: Boolean(supported),
    supportGrant: supported ? { id: supported.grantId, expiresAt: supported.expiresAt.toISOString() } : null,
  };
}

export const getContext = cache(loadContext);

export const CHANGE_PASSWORD_PATH = "/change-password";

/**
 * The page for someone signed in to the console without an active console admin record (it was
 * disabled after they signed in). Null when this app is theirs. The garage app needs no check
 * here: its context never holds console roles, and without a garage the guards send people to
 * /no-access.
 */
function wrongSurface(ctx: AppContext): string | null {
  if (appSurface() === "console" && !ctx.platform) return "/no-access?reason=garage-account";
  return null;
}

/** Where a signed-in user lands. */
export function homeFor(ctx: AppContext): string {
  const wrong = wrongSurface(ctx);
  if (wrong) return wrong;
  if (ctx.mustChangePassword) return CHANGE_PASSWORD_PATH;
  if (ctx.mustSetUpMfa) return MFA_SETUP_PATH;
  // The console opens on its overview; a garage opens there only in support mode.
  if (appSurface() === "console" && !ctx.support) return "/admin";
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
  if (appSurface() === "console" && !ctx.support) redirect("/admin");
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
  if (ctx && appSurface() === "console" && !ctx.support) throw new ForbiddenError();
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
  if (appSurface() === "garage") notFound();
  const ctx = await requireUser();
  if (!ctx.platform) redirect(homeFor(ctx));
  if (area && !ctx.platform.areas.includes(area)) redirect("/admin");
  return ctx as AppContext & { platform: NonNullable<AppContext["platform"]> };
}

export type PlatformContext = AppContext & { platform: NonNullable<AppContext["platform"]> };

/** Console server actions and route handlers: throw instead of redirecting. */
export async function assertPlatform(area?: PlatformArea, opts: { superAdmin?: boolean } = {}): Promise<PlatformContext> {
  if (appSurface() === "garage") throw new ForbiddenError();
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
