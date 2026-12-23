import { describe, expect, it } from "vitest";
import { DEFAULT_INVENTORY_SETTINGS, parseInventorySettings } from "@bms-carvolf/core/features/settings/settings-schemas";
import { shortfallMilli, stockLabel, stockOption, stockView } from "@bms-carvolf/core/features/inventory/parts/stock-helpers";
import { canReport, visibleReports } from "@bms-carvolf/core/features/reports/reports";
import { MODULE_KEYS } from "@bms-carvolf/config/modules";
import { roleTemplate } from "@bms-carvolf/config/role-templates";

const qty = (q: string) => `${q} nos`;

describe("inventory setting", () => {
  it("is off unless a garage turns it on", () => {
    expect(DEFAULT_INVENTORY_SETTINGS).toEqual({ trackQuantity: false });
    expect(parseInventorySettings(undefined)).toEqual({ trackQuantity: false });
    expect(parseInventorySettings({ trackQuantity: "yes" })).toEqual({ trackQuantity: false });
    expect(parseInventorySettings({ trackQuantity: true })).toEqual({ trackQuantity: true });
  });
});

describe("stock shown without counting", () => {
  it("uses the hand-set flag and never a quantity", () => {
    expect(stockView({ available: "12", reorderLevel: "2", isAvailable: true }, false)).toEqual({ status: "in_stock", quantity: null });
    expect(stockView({ available: "12", reorderLevel: "2", isAvailable: false }, false)).toEqual({ status: "out_of_stock", quantity: null });
  });

  it("works from the quantity when the garage counts stock", () => {
    expect(stockView({ available: "2", reorderLevel: "2", isAvailable: false }, true)).toEqual({ status: "low_stock", quantity: "2" });
    expect(stockView({ available: "0", reorderLevel: null, isAvailable: true }, true)).toEqual({ status: "out_of_stock", quantity: "0" });
  });

  it("gives pickers no quantity and no shortfall when stock isn't counted", () => {
    const off = stockOption("7", true, false);
    expect(off).toEqual({ available: "0", inStock: true, trackQuantity: false });
    expect(stockLabel(off, qty)).toBe("In stock");
    expect(stockLabel(stockOption("7", false, false), qty)).toBe("Out of stock");
    expect(shortfallMilli(off, 5000)).toBe(0);
  });

  it("labels and short-checks counted stock as before", () => {
    const on = stockOption("2", false, true);
    expect(on.inStock).toBe(true);
    expect(stockLabel(on, qty)).toBe("2 nos available");
    expect(shortfallMilli(on, 5000)).toBe(3000);
    expect(stockLabel(stockOption("0", true, true), qty)).toBe("Out of stock");
  });
});

describe("Stock Valuation report", () => {
  const admin = { modules: MODULE_KEYS, permissions: roleTemplate("garage_admin")!.permissions };
  it("is hidden when the garage doesn't count stock", () => {
    expect(canReport(admin, "stock", "view", { trackQuantity: false })).toBe(false);
    expect(visibleReports(admin, { trackQuantity: false }).map((r) => r.key)).toEqual(expect.not.arrayContaining(["stock", "slow-moving"]));
    expect(canReport(admin, "slow-moving", "view", { trackQuantity: false })).toBe(false);
  });
  it("shows when the garage counts stock", () => {
    expect(canReport(admin, "stock", "view", { trackQuantity: true })).toBe(true);
  });
});
