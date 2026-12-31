import { can, garageModules, sanitizePermissions, type ModuleOverride, type WorkflowSwitches } from "@bms-carvolf/authorization/access";
import type { ModuleKey } from "@bms-carvolf/config/modules";

import { ALERT_EVENTS, type AlertEvent, type AlertSettings } from "../settings/settings-schemas";

/*
 * Pure notification rules shared by the emitter, the bell and their tests (no DB, no server-only).
 */

/** Feed events. The alert settings cover ALERT_EVENTS; the others have no setting and are always on. */
export type NotifyEvent = AlertEvent | "rwr" | "appointment_requested" | "registration_requested";
export type Severity = "info" | "warning" | "critical";

export function isSeverity(value: string): value is Severity {
  return value === "info" || value === "warning" || value === "critical";
}

/** In-app delivery follows the garage's "push" channel; events without a setting are always on. */
export function pushEnabled(settings: AlertSettings, event: NotifyEvent): boolean {
  return (ALERT_EVENTS as readonly string[]).includes(event) ? settings.events[event as AlertEvent].push : true;
}

/** One login-holding, active staff member of the garage, as the recipient query returns them. */
export type RecipientCandidate = {
  userId: string;
  roleKey: string | null;
  permissions: unknown;
  /** staff_branch assignments; empty = every branch. */
  branchIds: readonly string[];
};

export type GarageModules = { planModules: readonly string[]; overrides: readonly ModuleOverride[]; workflow?: Partial<WorkflowSwitches> | null; products?: readonly string[] };

/**
 * Who receives an event. The same rules as the session (src/server/auth/session.ts):
 * the module must be enabled for the garage (plan ∩ overrides + always-on, minus workflow steps it left off) and the person's
 * role must grant "view" on it; with a branch, Garage Admins and staff without assignments
 * see every branch, everyone else only their assigned ones. The actor never notifies themselves.
 */
export function selectRecipients(
  candidates: readonly RecipientCandidate[],
  garage: GarageModules,
  opts: { module: ModuleKey; branchId?: string | null; actorId?: string | null },
): string[] {
  const modules = garageModules(garage.planModules, garage.overrides, garage.workflow, garage.products);
  if (!modules.includes(opts.module)) return [];
  const out = new Set<string>();
  for (const c of candidates) {
    if (!c.userId || c.userId === opts.actorId) continue;
    if (!can({ modules, permissions: sanitizePermissions(c.permissions) }, opts.module, "view")) continue;
    if (opts.branchId && c.roleKey !== "garage_admin" && c.branchIds.length > 0 && !c.branchIds.includes(opts.branchId)) continue;
    out.add(c.userId);
  }
  return [...out];
}

/** Low stock fires once, when available goes from above the reorder level to at or below it. */
export function crossedReorderLevel(beforeMilli: number, afterMilli: number, reorderMilli: number): boolean {
  return beforeMilli > reorderMilli && afterMilli <= reorderMilli;
}

/** Where a feed item opens. Unknown or missing entities open nothing. */
export function notificationHref(n: { type: string; entityType: string | null; entityId: string | null }): string | null {
  if (!n.entityId) return null;
  const id = n.entityId;
  switch (n.entityType) {
    case "job":
      if (n.type === "vehicle_ready") return `/delivery/${id}`;
      if (n.type === "rwr") return `/rwr`;
      // Delivered vehicles and their ratings live under Completed Jobs.
      if (n.type === "vehicle_delivered" || n.type === "rating_received") return `/completed/${id}`;
      return `/check-in?job=${id}`;
    case "estimate":
      return `/estimates/${id}`;
    case "work_order":
      return n.type === "sent_to_qc" ? `/qc/${id}` : `/job-sheets/${id}`;
    case "invoice":
      return `/invoices/${id}`;
    case "payment":
      return `/payments/receipts/${id}`;
    case "part":
      return `/inventory/parts/${id}`;
    case "purchase_order":
      return `/inventory/purchase-orders/${id}`;
    case "stock":
      return "/inventory/part-in";
    case "appointment":
      return `/appointments?tab=requests&appointment=${id}`;
    case "customer_link":
      return `/appointments/registrations?registration=${id}`;
    default:
      return null;
  }
}

/** Module that must be viewable to open a feed item (the link is hidden otherwise). */
export function notificationModule(n: { type: string; entityType: string | null }): ModuleKey | null {
  switch (n.entityType) {
    case "job":
      if (n.type === "vehicle_delivered" || n.type === "rating_received") return "completed";
      return n.type === "vehicle_ready" ? "delivery" : n.type === "rwr" ? "rwr" : "check_in";
    case "estimate":
      return "estimates";
    case "work_order":
      return n.type === "sent_to_qc" ? "qc" : "job_sheets";
    case "invoice":
      return "invoices";
    case "payment":
      return "payments";
    case "part":
    case "purchase_order":
    case "stock":
      return "inventory";
    case "appointment":
    case "customer_link":
      return "appointments";
    default:
      return null;
  }
}

/** "3 unread notifications" for the bell's accessible name. */
export function unreadLabel(n: number): string {
  if (n <= 0) return "Notifications, none unread";
  return `${n} unread ${n === 1 ? "notification" : "notifications"}`;
}
