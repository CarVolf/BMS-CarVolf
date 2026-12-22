import { describe, expect, it } from "vitest";
import { roleTemplate } from "@bms-carvolf/config/role-templates";
import { DEFAULT_ALERT_SETTINGS, parseAlertSettings } from "@bms-carvolf/core/features/settings/settings-schemas";
import {
  crossedReorderLevel,
  notificationHref,
  notificationModule,
  pushEnabled,
  selectRecipients,
  unreadLabel,
  type RecipientCandidate,
} from "@bms-carvolf/core/features/notifications/rules";

const perms = (key: string) => roleTemplate(key)!.permissions;
const person = (userId: string, roleKey: string, branchIds: string[] = []): RecipientCandidate => ({ userId, roleKey, permissions: perms(roleKey), branchIds });

const ALL_STEPS = { check_in: true, inspections: true, qc: true };
const garage = { planModules: ["check_in", "qc", "inventory", "invoices", "payments", "rwr", "job_sheets"], overrides: [], products: [], branchProducts: [], workflow: ALL_STEPS };
const team = [
  person("admin", "garage_admin", ["b2"]),
  person("advisor", "cco"),
  person("tech", "technician", ["b1"]),
  // A role the garage made itself: QC only.
  { userId: "qc", roleKey: "qc_lead", permissions: { qc: ["view", "create", "edit"], job_sheets: ["view"] }, branchIds: ["b2"] },
  person("store", "inventory_manager"),
];

describe("selectRecipients", () => {
  it("tells no one about a product line the garage doesn't have", () => {
    expect(selectRecipients(team, { ...garage, products: ["inventory"] }, { module: "job_sheets" })).toEqual([]);
    expect(selectRecipients(team, { ...garage, products: ["inventory"] }, { module: "inventory" })).toContain("store");
  });

  it("tells no one about a line the event's branch doesn't use", () => {
    expect(selectRecipients(team, { ...garage, branchProducts: ["inventory"] }, { module: "job_sheets", branchId: "b1" })).toEqual([]);
    expect(selectRecipients(team, { ...garage, branchProducts: ["inventory"] }, { module: "inventory", branchId: "b1" })).toContain("store");
  });

  it("needs view on the module through the role", () => {
    expect(selectRecipients(team, garage, { module: "qc" }).sort()).toEqual(["admin", "qc"]);
    expect(selectRecipients(team, garage, { module: "inventory" })).toContain("tech");
    expect(selectRecipients(team, garage, { module: "inventory" })).not.toContain("qc");
  });

  it("needs the module enabled for the garage (plan, then overrides)", () => {
    expect(selectRecipients(team, { planModules: ["check_in"], overrides: [], products: [], branchProducts: [], workflow: ALL_STEPS }, { module: "qc" })).toEqual([]);
    expect(selectRecipients(team, { planModules: ["check_in"], overrides: [{ moduleKey: "qc", enabled: true }], products: [], branchProducts: [], workflow: ALL_STEPS }, { module: "qc" }).sort()).toEqual(["admin", "qc"]);
    expect(selectRecipients(team, { ...garage, overrides: [{ moduleKey: "qc", enabled: false }] }, { module: "qc" })).toEqual([]);
  });

  it("skips workflow steps the garage left off in Settings", () => {
    expect(selectRecipients(team, { ...garage, workflow: { ...ALL_STEPS, qc: false } }, { module: "qc" })).toEqual([]);
    expect(selectRecipients(team, { ...garage, workflow: undefined }, { module: "check_in" })).toEqual([]);
    expect(selectRecipients(team, { ...garage, workflow: undefined }, { module: "inventory" })).toContain("tech");
  });

  it("limits to people who can see the branch; admins and unassigned staff see all", () => {
    const b1 = selectRecipients(team, garage, { module: "inventory", branchId: "b1" });
    expect(b1).toEqual(expect.arrayContaining(["admin", "advisor", "tech"]));
    const b2 = selectRecipients(team, garage, { module: "inventory", branchId: "b2" });
    expect(b2).not.toContain("tech");
    expect(b2).toContain("admin");
  });

  it("skips the actor and bad role data", () => {
    expect(selectRecipients(team, garage, { module: "qc", actorId: "qc" })).toEqual(["admin"]);
    const odd: RecipientCandidate[] = [{ userId: "x", roleKey: null, permissions: { qc: ["fly"], nope: ["view"] }, branchIds: [] }];
    expect(selectRecipients(odd, garage, { module: "qc" })).toEqual([]);
  });
});

describe("pushEnabled", () => {
  it("follows the push channel of the event and keeps RWR always on", () => {
    expect(pushEnabled(DEFAULT_ALERT_SETTINGS, "vehicle_checked_in")).toBe(true);
    expect(pushEnabled(DEFAULT_ALERT_SETTINGS, "invoice_raised")).toBe(false);
    const off = parseAlertSettings({ events: { vehicle_checked_in: { email: false, whatsapp: false, sms: false, push: false } } });
    expect(pushEnabled(off, "vehicle_checked_in")).toBe(false);
    expect(pushEnabled(off, "rwr")).toBe(true);
  });
});

describe("crossedReorderLevel", () => {
  it("fires only when available goes from above to at or below the level", () => {
    expect(crossedReorderLevel(6000, 5000, 5000)).toBe(true);
    expect(crossedReorderLevel(6000, 4000, 5000)).toBe(true);
    expect(crossedReorderLevel(5000, 4000, 5000)).toBe(false); // already low
    expect(crossedReorderLevel(4000, 6000, 5000)).toBe(false); // restock
    expect(crossedReorderLevel(1000, 0, 0)).toBe(true); // no level: out of stock
  });
});

describe("notificationHref", () => {
  it("opens the screen for each entity", () => {
    const id = "0190a1b2-0000-7000-8000-000000000001";
    expect(notificationHref({ type: "vehicle_checked_in", entityType: "job", entityId: id })).toBe(`/check-in?job=${id}`);
    expect(notificationHref({ type: "vehicle_ready", entityType: "job", entityId: id })).toBe(`/delivery/${id}`);
    expect(notificationHref({ type: "sent_to_qc", entityType: "work_order", entityId: id })).toBe(`/qc/${id}`);
    expect(notificationHref({ type: "invoice_raised", entityType: "invoice", entityId: id })).toBe(`/invoices/${id}`);
    expect(notificationHref({ type: "low_stock", entityType: "part", entityId: id })).toBe(`/inventory/parts/${id}`);
    expect(notificationHref({ type: "payment_received", entityType: "payment", entityId: id })).toBe(`/payments/receipts/${id}`);
    expect(notificationHref({ type: "x", entityType: "thing", entityId: id })).toBeNull();
    expect(notificationModule({ type: "rwr", entityType: "job" })).toBe("rwr");
  });

  it("labels the badge for screen readers", () => {
    expect(unreadLabel(3)).toBe("3 unread notifications");
    expect(unreadLabel(1)).toBe("1 unread notification");
  });
});
