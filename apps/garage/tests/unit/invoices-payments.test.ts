import { describe, expect, it, vi } from "vitest";
import { can } from "@bms-carvolf/authorization/access";
import { roleTemplate } from "@bms-carvolf/config/role-templates";
import { MODULE_KEYS } from "@bms-carvolf/config/modules";
import { invoiceDisplay, invoiceSchema, priceInvoice, taxBySlab, upiPayUrl, type InvoiceInput } from "@bms-carvolf/core/features/invoices/schemas";
import { csvCell, paiseToCsv, toCsv } from "@bms-carvolf/core/lib/csv";
import { addMonths, ageBucket, daysPastDue, lastMonths, periodRange } from "@bms-carvolf/core/features/payments/periods";
import { PAYMENT_METHOD_OPTIONS, recordPaymentSchema, referenceField } from "@bms-carvolf/core/features/payments/schemas";

// The export route's dependencies: a stand-in DAL whose guard we control, and no real database.
// A plain function rather than vi.fn(): the guard rejects, and the handler must catch that itself.
const session = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@bms-carvolf/core/server/auth/session", () => {
  class ForbiddenError extends Error {}
  return {
    ForbiddenError,
    requireModule: vi.fn(),
    assertCan: async (...args: unknown[]) => {
      session.calls.push(args);
      throw new ForbiddenError("You don't have permission to do that.");
    },
  };
});
vi.mock("@bms-carvolf/core/server/db", () => ({ db: {} }));
vi.mock("@bms-carvolf/core/server/audit", () => ({ logActivity: vi.fn() }));

describe("invoice schema", () => {
  const base: InvoiceInput = {
    customerId: "01960000-0000-7000-8000-000000000001",
    vehicleId: "",
    jobInvoice: false,
    customerGstin: "",
    placeOfSupplyStateId: "01960000-0000-7000-8000-000000000002",
    withGst: true,
    lines: [{ kind: "labour", garageServiceId: "", partId: "", description: "Wheel alignment", hsnSac: "998714", quantity: "1", unit: "nos", unitPrice: "600", discount: "", taxRate: "1800" }],
    dueDate: "",
    notes: "",
    terms: "",
    intent: "draft",
  };

  it("parses rupee strings to paise and normalises the GSTIN", () => {
    const v = invoiceSchema.parse({ ...base, customerGstin: "27aapfu0939f1zv" });
    expect(v.customerGstin).toBe("27AAPFU0939F1ZV");
    expect(v.lines[0]).toMatchObject({ unitPrice: 600_00, discount: 0, taxRate: 1800, quantity: "1", partId: null });
  });

  it("rejects a bad GSTIN, a discount above the line, and counter-sale parts without an inventory part", () => {
    const issues = (input: InvoiceInput) => (invoiceSchema.safeParse(input).error?.issues ?? []).map((i) => i.path.join("."));
    expect(issues({ ...base, customerGstin: "27AAPFU0939F1ZA" })).toContain("customerGstin");
    expect(issues({ ...base, lines: [{ ...base.lines[0]!, discount: "700" }] })).toContain("lines.0.discount");
    expect(issues({ ...base, lines: [{ ...base.lines[0]!, kind: "part", description: "Oil filter" }] })).toContain("lines.0.partId");
    // A job's draft may carry a part line from the job card with no inventory part.
    expect(issues({ ...base, jobInvoice: true, customerId: "", lines: [{ ...base.lines[0]!, kind: "part", description: "Oil filter" }] })).toEqual([]);
    expect(issues({ ...base, lines: [] })).toContain("lines");
  });
});

describe("invoice money", () => {
  const lines = [
    { quantity: "2", unitPrice: 500_00, discount: 0, taxRate: 1800 },
    { quantity: "1", unitPrice: 300_00, discount: 50_00, taxRate: 500 },
  ];
  it("splits CGST/SGST intra-state and IGST inter-state", () => {
    expect(priceInvoice(lines, { withGst: true, interState: false }).totals).toMatchObject({ taxableAmount: 1250_00, cgst: 96_25, sgst: 96_25, igst: 0, total: 1443_00 });
    expect(priceInvoice(lines, { withGst: true, interState: true }).totals).toMatchObject({ cgst: 0, sgst: 0, igst: 192_50 });
  });
  it("charges nothing without GST (payment memo)", () => {
    const p = priceInvoice(lines, { withGst: false, interState: true });
    expect(p.totals).toMatchObject({ taxTotal: 0, total: 1250_00 });
    expect(p.lines.every((l) => l.taxRate === 0)).toBe(true);
  });
  it("summarises tax by slab", () => {
    const p = priceInvoice(lines, { withGst: true, interState: false });
    expect(taxBySlab(p.lines).map((s) => [s.rate, s.taxable])).toEqual([
      [500, 250_00],
      [1800, 1000_00],
    ]);
  });
  it("shows drafts and voids apart from payment status", () => {
    expect(invoiceDisplay({ status: "draft", paymentStatus: "unpaid" })).toBe("draft");
    expect(invoiceDisplay({ status: "void", paymentStatus: "unpaid" })).toBe("void");
    expect(invoiceDisplay({ status: "issued", paymentStatus: "partial" })).toBe("partial");
  });
  it("builds a UPI link with the exact balance", () => {
    expect(upiPayUrl("sharma.motors@okhdfc", "Sharma Motors & Sons", 1475_50, "INV/2026-27/0001")).toBe(
      "upi://pay?pa=sharma.motors%40okhdfc&pn=Sharma%20Motors%20%26%20Sons&am=1475.50&cu=INR&tn=INV%2F2026-27%2F0001",
    );
  });
});

describe("billing periods and ageing", () => {
  it("works out India-time months and financial years", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(periodRange("month", "2026-11-14")).toEqual({ from: "2026-11-01", to: "2026-12-01" });
    expect(periodRange("last_month", "2026-01-05")).toEqual({ from: "2025-12-01", to: "2026-01-01" });
    expect(periodRange("fy", "2027-02-10")).toEqual({ from: "2026-04-01", to: "2027-04-01" });
    expect(lastMonths("2026-02-10", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
  });
  it("ages by days past the due date", () => {
    expect(daysPastDue("2026-11-14", "2026-11-14")).toBe(0);
    expect(daysPastDue("2026-12-01", "2026-11-14")).toBe(-17);
    expect(daysPastDue("2026-08-16", "2026-11-14")).toBe(90);
    expect([-5, 0, 30, 31, 60, 61, 90, 91].map(ageBucket)).toEqual(["0-30", "0-30", "0-30", "31-60", "31-60", "61-90", "61-90", "90+"]);
  });
});

describe("CSV", () => {
  it("quotes commas and quotes, and defuses spreadsheet formulas", () => {
    expect(csvCell('Sharma, "Ravi"')).toBe('"Sharma, ""Ravi"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("  =cmd|' /C calc'!A0")).toBe("'  =cmd|' /C calc'!A0");
    expect(csvCell(" @SUM(A1)")).toBe("' @SUM(A1)");
    expect(csvCell("Ravi = owner")).toBe("Ravi = owner");
    expect(csvCell(-5)).toBe("-5");
    expect(toCsv(["A", "B"], [[1, null]])).toBe("A,B\r\n1,\r\n");
    expect(paiseToCsv(1475_50)).toBe("1475.50");
  });
});

describe("outstanding CSV export access", () => {
  const access = (key: string) => ({ modules: [...MODULE_KEYS], permissions: roleTemplate(key)!.permissions });

  it("only roles with payments.export may export", () => {
    expect(can(access("cco"), "payments", "export")).toBe(true);
    expect(can(access("garage_admin"), "payments", "export")).toBe(true);
    expect(can(access("technician"), "payments", "export")).toBe(false);
  });

  it("the route handler re-checks payments.export and refuses without it", async () => {
    const { GET } = await import("@/app/(garage)/payments/export/route");
    const res = await GET(new Request("http://localhost/payments/export"));
    expect(session.calls).toEqual([["payments", "export"]]);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("Invoice No.");
  });
});

describe("Record Payment method and reference", () => {
  const base = { customerId: "00000000-0000-4000-8000-000000000001", mode: "full" as const, amount: "2500", receivedOn: "2026-12-01", invoiceIds: ["00000000-0000-4000-8000-000000000002"] };
  const referenceError = (method: string, reference = "") => {
    const r = recordPaymentSchema.safeParse({ ...base, method, reference });
    return r.success ? null : (r.error.issues.find((i) => i.path[0] === "reference")?.message ?? null);
  };

  it("lists Cash first", () => {
    expect(PAYMENT_METHOD_OPTIONS[0].value).toBe("cash");
  });

  it("asks for a required Cheque No. on cheque payments", () => {
    expect(referenceField("cheque")).toMatchObject({ label: "Cheque No.", required: true });
    expect(referenceError("cheque")).toBe("Enter the cheque number.");
    expect(referenceError("cheque", "004512")).toBeNull();
  });

  it("asks for the card's last 6 digits on card payments", () => {
    expect(referenceField("card")).toMatchObject({ label: "Card No. (last 6 digits)", required: true });
    expect(referenceError("card")).toBe("Enter the last 6 digits of the card.");
    expect(referenceError("card", "4417")).toBe("Enter the last 6 digits of the card.");
    expect(referenceError("card", "52441A")).toBe("Enter the last 6 digits of the card.");
    expect(referenceError("card", "524417")).toBeNull();
  });

  it("asks for a Reference No. on bank transfers and a UTR on net banking", () => {
    expect(referenceField("bank_transfer")).toMatchObject({ label: "Reference No.", required: true });
    expect(referenceError("bank_transfer")).toBe("Enter the reference number.");
    expect(referenceError("bank_transfer", "UTR8812345")).toBeNull();
    expect(referenceField("net_banking")).toMatchObject({ required: true });
    expect(referenceError("net_banking")).toBe("Enter the transaction reference (UTR).");
  });

  it("leaves the reference optional for cash and UPI", () => {
    for (const m of ["cash", "upi"]) {
      expect(referenceField(m)).toMatchObject({ label: "Reference", required: false });
      expect(referenceError(m)).toBeNull();
    }
  });
});
