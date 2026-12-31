import { describe, expect, it } from "vitest";
import { MODULE_KEYS, PLAN_MODULE_DEFAULTS } from "@bms-carvolf/config/modules";
import { roleTemplate } from "@bms-carvolf/config/role-templates";
import { B2CL_LIMIT, buildGstr1, docSeries, type GstLine } from "@bms-carvolf/core/features/reports/gstr1";
import { canReport, isReportKey, reportQuery, visibleReports } from "@bms-carvolf/core/features/reports/reports";

const access = (key: string, modules: readonly string[] = MODULE_KEYS) => ({ modules: modules as typeof MODULE_KEYS, permissions: roleTemplate(key)!.permissions });
const keys = (key: string, modules?: readonly string[]) => visibleReports(access(key, modules)).map((r) => r.key);

describe("report access", () => {
  it("shows each role the reports whose source module it can view", () => {
    expect(keys("garage_admin")).toEqual(["sales", "collections", "gst", "stock", "turnaround"]);
    expect(keys("cco")).toEqual(["sales", "collections", "gst", "stock", "turnaround"]);
    expect(keys("inventory_manager")).toEqual(["stock", "turnaround"]); // no Invoices or Payments view
    expect(keys("technician")).toEqual([]); // no Reports right
  });

  it("needs Reports · Export to download", () => {
    expect(canReport(access("garage_admin"), "sales", "export")).toBe(true);
    expect(canReport(access("manager"), "gst", "export")).toBe(true);
    expect(canReport(access("cco"), "sales", "view")).toBe(true);
    expect(canReport(access("cco"), "sales", "export")).toBe(false);
  });

  it("is off on plans without the reports module", () => {
    expect(keys("garage_admin", PLAN_MODULE_DEFAULTS.free)).toEqual([]);
    expect(keys("garage_admin", PLAN_MODULE_DEFAULTS.professional)).toHaveLength(5);
  });

  it("accepts only known report keys", () => {
    expect(isReportKey("gst")).toBe(true);
    expect(isReportKey("../invoices")).toBe(false);
    expect(isReportKey(undefined)).toBe(false);
  });

  it("keeps non-default filters in links, and drops the period for stock", () => {
    expect(reportQuery({ period: "month", branch: "b1" }, "b1")).toBe("");
    expect(reportQuery({ period: "year", branch: "all" }, "b1")).toBe("period=year&branch=all");
    expect(reportQuery({ period: "year", branch: "b1" }, "b1", false)).toBe("");
  });
});

/** A valid GSTIN (check digit passes). */
const GSTIN = "27AAPFU0939F1ZV";
let seq = 0;
function line(o: Partial<GstLine> = {}): GstLine {
  return {
    invoiceId: `i${++seq}`,
    number: `INV-2026-${String(seq).padStart(4, "0")}`,
    date: "2026-11-10",
    customerName: "Ravi Sharma",
    gstin: null,
    sellerGstin: "08AAPFU0939F1ZU",
    pos: { code: "08", name: "Rajasthan" },
    posFromBranch: false,
    interState: false,
    reverseCharge: false,
    invoiceValue: 1180_00,
    kind: "part",
    hsn: "8708",
    quantity: "1",
    unit: "nos",
    rate: 1800,
    taxable: 1000_00,
    cgst: 90_00,
    sgst: 90_00,
    igst: 0,
    ...o,
  };
}

describe("GSTR-1 tables", () => {
  it("sends GSTIN buyers to B2B, large inter-state B2C to B2CL and the rest to B2CS", () => {
    const big = { interState: true, invoiceValue: B2CL_LIMIT + 1, cgst: 0, sgst: 0, igst: 180_00, pos: { code: "27", name: "Maharashtra" } };
    const r = buildGstr1(
      [
        line({ gstin: GSTIN }),
        line({ ...big }),
        line({ ...big, invoiceValue: B2CL_LIMIT }), // exactly ₹1,00,000: B2C small
        line(),
        line(),
      ],
      [],
    );
    expect(r.b2b.map((x) => x.gstin)).toEqual([GSTIN]);
    expect(r.b2cl).toHaveLength(1);
    expect(r.b2cs).toEqual([
      { pos: "08-Rajasthan", rate: 1800, taxable: 2000_00, cgst: 180_00, sgst: 180_00, igst: 0 },
      { pos: "27-Maharashtra", rate: 1800, taxable: 1000_00, cgst: 0, sgst: 0, igst: 180_00 },
    ]);
    expect(r.issues).toEqual([]);
  });

  it("puts 0% lines in Nil Rated, not B2B or B2CS, and still in the HSN summary", () => {
    const id = "mixed";
    const r = buildGstr1([line({ invoiceId: id, gstin: GSTIN }), line({ invoiceId: id, gstin: GSTIN, rate: 0, taxable: 200_00, cgst: 0, sgst: 0, hsn: "4011" }), line({ rate: 0, taxable: 50_00, cgst: 0, sgst: 0 })], []);
    expect(r.b2b.map((x) => x.rate)).toEqual([1800]);
    expect(r.b2cs).toEqual([]);
    expect(r.nil.find((x) => x.key === "intra_reg")!.amount).toBe(200_00);
    expect(r.nil.find((x) => x.key === "intra_unreg")!.amount).toBe(50_00);
    expect(r.hsnB2b.map((x) => [x.hsn, x.rate])).toEqual([["4011", 0], ["8708", 1800]]);
  });

  it("reports services with UQC NA and no quantity, parts by unit", () => {
    const r = buildGstr1([line({ kind: "labour", hsn: "9987", quantity: "3" }), line({ unit: "litre", quantity: "3.5" }), line({ unit: "litre", quantity: "1.25" })], []);
    expect(r.hsnB2c.map((x) => [x.hsn, x.uqc, x.quantity])).toEqual([
      ["8708", "LTR-LITRES", "4.75"],
      ["9987", "NA", "0"],
    ]);
  });

  it("flags what the portal would reject", () => {
    const r = buildGstr1([line({ gstin: "27AAPFU0939F1ZX" }), line({ hsn: "87" }), line({ pos: null }), line({ sellerGstin: "27AAPFU0939F1ZV" })], []);
    const problems = r.issues.map((x) => x.problem).join("\n");
    expect(problems).toContain("fails the check digit");
    expect(problems).toContain("under 4 digits");
    expect(problems).toContain("No place of supply");
    expect(problems).toContain("2 seller GSTINs");
  });

  it("lists each number series with its range and cancelled count", () => {
    expect(docSeries([{ number: "INV-2026-0010", voided: false }, { number: "INV-2026-0009", voided: true }, { number: "INV-2026-0012", voided: false }, { number: "INV-2027-0001", voided: false }])).toEqual([
      { prefix: "INV-2026-", from: "INV-2026-0009", to: "INV-2026-0012", total: 3, cancelled: 1 },
      { prefix: "INV-2027-", from: "INV-2027-0001", to: "INV-2027-0001", total: 1, cancelled: 0 },
    ]);
  });
});
