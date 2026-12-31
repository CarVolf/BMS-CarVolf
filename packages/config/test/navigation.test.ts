import { describe, expect, it } from "vitest";
import { MODULES } from "@bms-carvolf/config/modules";
import { activeNavKey, buildNav, sectionTabs } from "@bms-carvolf/config/navigation";

const only = (...keys: string[]) => MODULES.filter((m) => keys.includes(m.key));

describe("Job Cards section", () => {
  it("puts Payments inside the section, between the order and delivery", () => {
    const tabs = sectionTabs("service_order", only("job_sheets", "payments", "delivery", "completed"));
    expect(tabs.map((t) => t.label)).toEqual(["Job Cards", "Payments", "Ready to Deliver", "Completed Jobs"]);
    expect(tabs[1]!.href).toBe("/job-sheets/payments");
  });

  it("lights Job Cards, not Finance, on the Payments step", () => {
    const items = buildNav(only("job_sheets", "payments", "invoices")).flatMap((s) => s.items);
    expect(activeNavKey(items, "/job-sheets/payments")).toBe("service_order");
    expect(activeNavKey(items, "/payments")).toBe("billing");
  });

  it("shows the section to someone who can only take payments, linking to Payments", () => {
    const entry = buildNav(only("payments", "invoices")).flatMap((s) => s.items).find((i) => i.key === "service_order");
    expect(entry?.href).toBe("/job-sheets/payments");
  });

  it("drops the section when the garage itself has no Job Cards (Inventory only)", () => {
    const visible = only("payments", "invoices", "inventory");
    const garage = ["payments", "invoices", "inventory"] as const;
    const keys = buildNav(visible, garage).flatMap((s) => s.items).map((i) => i.key);
    expect(keys).not.toContain("service_order");
    expect(keys).toEqual(expect.arrayContaining(["billing", "inventory"]));
    expect(sectionTabs("service_order", visible, garage)).toEqual([]);
    // Someone who only takes payments, in a garage that does have Job Cards, keeps it.
    expect(buildNav(visible, [...garage, "job_sheets"]).flatMap((s) => s.items).map((i) => i.key)).toContain("service_order");
  });

  it("hides Payments from people without the payments module", () => {
    expect(sectionTabs("service_order", only("job_sheets", "delivery")).map((t) => t.label)).not.toContain("Payments");
  });
});

describe("section links", () => {
  it("open every section on its first tab", () => {
    const visible = MODULES.filter((m) => m.release <= 1);
    const items = buildNav(visible).flatMap((g) => g.items);
    const billing = items.find((i) => i.key === "billing")!;
    expect(billing.href).toBe("/invoices"); // Invoices is the first tab, before Payments
    for (const key of ["service_order", "billing", "settings"] as const) {
      const item = items.find((i) => i.key === key)!;
      expect(item.href).toBe(sectionTabs(key, visible)[0]!.href);
    }
  });
});

describe("purchase orders", () => {
  it("lights Purchase Orders on its own pages, and Inventory on parts and suppliers", () => {
    const nav = buildNav(MODULES.filter((m) => m.release <= 1)).flatMap((g) => g.items);
    expect(activeNavKey(nav, "/inventory/purchase-orders")).toBe("purchase_orders");
    expect(activeNavKey(nav, "/inventory/suppliers")).toBe("inventory");
    expect(activeNavKey(nav, "/inventory/part-in")).toBe("purchase_orders");
    expect(activeNavKey(nav, "/inventory/suppliers/01a1eed7-d1ba-7bd7-90df-b6a73252c084")).toBe("inventory");
    expect(activeNavKey(nav, "/inventory/parts")).toBe("inventory");
  });
});

describe("Vehicles & Customers entry", () => {
  const records = (keys: string[]) => buildNav(only(...keys)).flatMap((s) => s.items).find((i) => i.key === "records");
  it("reads Vehicles when only vehicles are visible (garage roles), the full name with customers too", () => {
    expect(records(["vehicles"])?.label).toBe("Vehicles");
    expect(records(["vehicles", "customers"])?.label).toBe("Vehicles & Customers");
  });
});
