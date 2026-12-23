import { describe, expect, it } from "vitest";
import { addDays, ageBucket, billTotals, billYear, daysBetween, dueDateFor } from "@bms-carvolf/core/features/inventory/supplier-bills/money";

describe("supplier bill money and dates", () => {
  const lines = [{ quantity: "3", unitCost: 33_33, taxRate: 1800 }];
  it("rounds to the rupee, or takes the printed total and shows the difference", () => {
    // 99.99 + 18.00 = 117.99
    expect(billTotals(lines, false)).toMatchObject({ taxableAmount: 99_99, cgst: 9_00, sgst: 9_00, igst: 0, total: 118_00, roundOff: 1 });
    expect(billTotals(lines, true, 117_99)).toMatchObject({ cgst: 0, igst: 18_00, total: 117_99, roundOff: 0 });
    expect(billTotals(lines, false, 120_00).roundOff).toBe(2_01);
  });
  it("counts days across months, years and leap days", () => {
    expect(addDays("2026-12-23", 30)).toBe("2027-01-22");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect([dueDateFor("2026-11-01", 45), dueDateFor("2026-11-01", null)]).toEqual(["2026-12-16", "2026-11-01"]);
  });
  it("starts the financial year in April", () => {
    expect([billYear("2026-03-31"), billYear("2026-04-01")]).toEqual(["2025-26", "2026-27"]);
  });
  it("sorts bills by how overdue they are", () => {
    const today = "2026-12-23";
    expect([0, 1, 30, 31, 60, 61, 90, 91].map((n) => ageBucket(addDays(today, -n), today))).toEqual(["not_due", "d1_30", "d1_30", "d31_60", "d31_60", "d61_90", "d61_90", "d90_plus"]);
    expect(ageBucket("2027-01-01", today)).toBe("not_due");
  });
});
