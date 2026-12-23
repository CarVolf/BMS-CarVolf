import { describe, expect, it } from "vitest";
import { CURRENT_RELEASE, MODULES } from "@bms-carvolf/config/modules";
import { NAV_ENTRIES } from "@bms-carvolf/config/navigation";
import { featureMenu } from "@bms-carvolf/core/features/platform/features/menu-tree";

const entries = () => featureMenu().flatMap((g) => g.entries);
const entry = (key: string) => entries().find((e) => e.key === key)!;

describe("Garage Features menu", () => {
  it("lists every module exactly once (Purchase Orders only repeats Inventory's switch)", () => {
    const keys = entries().filter((e) => !e.sharedWith).flatMap((e) => e.options);
    expect([...keys].sort()).toEqual(MODULES.map((m) => m.key).sort());
  });

  it("follows the side menu: categories in order, Job Cards with its pages in tab order", () => {
    expect(featureMenu().map((g) => g.label).slice(0, 2)).toEqual(["Operations", "Service Operations"]);
    expect(entry("records").options).toEqual(["vehicles", "customers"]);
    expect(entry("service_order").options).toEqual(["check_in", "inspections", "job_sheets", "job_services", "qc", "delivery", "completed"]);
  });

  it("keeps Payments under Payments & Invoices and lists Purchase Orders with Inventory's switch", () => {
    expect(entry("billing").options).toEqual(["invoices", "payments"]);
    expect(entry("purchase_orders")).toMatchObject({ options: ["inventory"], sharedWith: "Inventory" });
    expect(entry("inventory").alsoIn).toEqual(["Purchase Orders"]);
  });

  it("matches the side menu this release, with later releases in their own group", () => {
    const groups = featureMenu();
    const current = groups.filter((g) => g.key !== "later");
    // Attendance only where that module exists (the console copy gets it later).
    const sidebar = ["Dashboard", "Vehicles & Customers", "Job Cards", "Insurance Claims", "Estimates", "RWR", "Payments & Invoices", "Purchase Orders", "Supplier Bills",
      "Inventory", "Reports", "Staff Management", "Attendance", "Branches", "Settings"];
    expect(current.flatMap((g) => g.entries.map((e) => e.label))).toEqual(sidebar.filter((l) => NAV_ENTRIES.some((e) => e.label === l)));
    for (const k of current.flatMap((g) => g.entries.flatMap((e) => e.options))) expect(MODULES.find((m) => m.key === k)!.release).toBe(CURRENT_RELEASE);
    const later = groups.at(-1)!;
    expect(later.label).toBe("Later Releases");
    expect(later.entries.map((e) => e.key)).toEqual(expect.arrayContaining(["engagement", "ai", "workshop", "documents", "audit"]));
  });
});
