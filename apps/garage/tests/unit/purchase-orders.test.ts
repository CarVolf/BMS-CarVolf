import { describe, expect, it } from "vitest";
import {
  isInterState,
  lineGross,
  poTotals,
  purchaseOrderSchema,
  receiveSchema,
  remainingQty,
  statusAfterReceipt,
  suggestReorderQty,
  paiseToInput,
} from "@bms-carvolf/core/features/inventory/purchase-orders/schemas";
import { maskAccountNumber, maskBankDetails, paymentTermsLabel, supplierSchema } from "@bms-carvolf/core/features/inventory/suppliers/schemas";

const PART_A = "01a1d566-0000-7000-8000-00000000000a";
const PART_B = "01a1d566-0000-7000-8000-00000000000b";
const SUPPLIER = "01a1d566-0000-7000-8000-0000000000c1";
const BRANCH = "01a1d566-0000-7000-8000-0000000000b1";

describe("PO maths", () => {
  it("multiplies decimal quantities exactly in paise", () => {
    expect(lineGross("3.5", 410_00)).toBe(1435_00);
    expect(lineGross("0.333", 100)).toBe(33); // 33.3 paise → 33
    expect(lineGross("2", null)).toBe(0);
  });

  it("totals lines with GST and treats blank costs as zero", () => {
    const t = poTotals([
      { quantity: "10", unitCost: 980_00, taxRate: 2800 },
      { quantity: "5.5", unitCost: null, taxRate: 1800 },
    ]);
    expect(t).toMatchObject({ taxableAmount: 9800_00, taxTotal: 2744_00, total: 12544_00 });
  });

  it("splits IGST only across states", () => {
    expect(isInterState("27AAPFU0939F1ZV", "27AABCU9603R1ZM")).toBe(false);
    expect(isInterState("29AAPFU0939F1ZV", "27AABCU9603R1ZM")).toBe(true);
    expect(isInterState(null, "27AABCU9603R1ZM")).toBe(false);
  });
});

describe("receipt status", () => {
  it("moves pending → partially received → received", () => {
    expect(statusAfterReceipt([{ quantityOrdered: "10.000", quantityReceived: "0.000" }])).toBe("pending");
    expect(statusAfterReceipt([{ quantityOrdered: "10", quantityReceived: "10" }, { quantityOrdered: "5.5", quantityReceived: "0" }])).toBe("partially_received");
    expect(statusAfterReceipt([{ quantityOrdered: "10", quantityReceived: "10.000" }, { quantityOrdered: "5.5", quantityReceived: "5.500" }])).toBe("received");
  });

  it("reports what's left", () => {
    expect(remainingQty({ quantityOrdered: "5.500", quantityReceived: "2.250" })).toBe("3.25");
  });
});

describe("purchaseOrderSchema", () => {
  const base = { supplierId: SUPPLIER, branchId: BRANCH, intent: "draft" as const, lines: [{ partId: PART_A, quantity: "2.5", unitCost: "", taxRate: "1800" }] };

  it("accepts a blank supplier but rejects malformed supplier IDs", () => {
    expect(purchaseOrderSchema.parse({ ...base, supplierId: "" }).supplierId).toBeNull();
    expect(purchaseOrderSchema.safeParse({ ...base, supplierId: "unknown" }).success).toBe(false);
  });

  it("accepts blank unit costs as null and normalises quantities", () => {
    const v = purchaseOrderSchema.parse({ ...base, lines: [{ partId: PART_A, quantity: "2.50", unitCost: "", taxRate: "1800" }] });
    expect(v.lines[0]).toEqual({ partId: PART_A, quantity: "2.5", unitCost: null, taxRate: 1800 });
  });

  it("parses rupees to paise", () => {
    const v = purchaseOrderSchema.parse({ ...base, lines: [{ partId: PART_A, quantity: "1", unitCost: "1,450.50", taxRate: "2800" }] });
    expect(v.lines[0]!.unitCost).toBe(1450_50);
  });

  it("rejects zero, negative and over-precise quantities", () => {
    for (const quantity of ["0", "-1", "1.2345", "abc"]) {
      expect(purchaseOrderSchema.safeParse({ ...base, lines: [{ ...base.lines[0], quantity }] }).success).toBe(false);
    }
  });

  it("rejects the same part twice and empty orders", () => {
    const dup = purchaseOrderSchema.safeParse({ ...base, lines: [base.lines[0], { ...base.lines[0] }] });
    expect(dup.success).toBe(false);
    expect(dup.error?.issues[0]?.path).toEqual(["lines", 1, "partId"]);
    expect(purchaseOrderSchema.safeParse({ ...base, lines: [] }).success).toBe(false);
    expect(purchaseOrderSchema.safeParse({ ...base, lines: [base.lines[0], { ...base.lines[0], partId: PART_B }] }).success).toBe(true);
  });

  it("receive treats blank as 0", () => {
    const v = receiveSchema.parse({ lines: [{ lineId: PART_A, quantity: "", unitCost: "" }] });
    expect(v.lines[0]).toEqual({ lineId: PART_A, quantity: "0", unitCost: null });
  });
});

describe("reorder suggestion", () => {
  it("tops up to max level, else twice the reorder level, at least 1", () => {
    expect(suggestReorderQty({ available: "2", maxLevel: "10.000", reorderLevel: "4" })).toBe("8");
    expect(suggestReorderQty({ available: "1", reorderLevel: "3" })).toBe("5");
    expect(suggestReorderQty({ available: "20", reorderLevel: "3" })).toBe("1");
    expect(suggestReorderQty({})).toBe("1");
    // Below zero after a force-closed job card: the deficit is ordered too.
    expect(suggestReorderQty({ available: "-3", reorderLevel: "2" })).toBe("7");
    expect(suggestReorderQty({ available: "-2.5" })).toBe("2.5");
  });

  it("formats paise for the form", () => {
    expect(paiseToInput(45000)).toBe("450");
    expect(paiseToInput(45050)).toBe("450.50");
    expect(paiseToInput(null)).toBe("");
  });
});

describe("suppliers", () => {
  const base = { name: "Bosch India Distributors", phone: "91234 56789", isDefault: false, isActive: true };

  it("masks bank account numbers", () => {
    expect(maskAccountNumber("50100234564321")).toBe("•••• 4321");
    expect(maskBankDetails({ bank: "HDFC Bank", accountNumber: "50100234564321", ifsc: "HDFC0001234" })).toEqual({
      bank: "HDFC Bank",
      accountNumber: "•••• 4321",
      ifsc: "HDFC0001234",
    });
    expect(maskBankDetails({})).toBeNull();
  });

  it("labels payment terms", () => {
    expect(paymentTermsLabel(0)).toBe("Due on Receipt");
    expect(paymentTermsLabel(30)).toBe("Net 30");
    expect(paymentTermsLabel(null)).toBe("—");
  });

  it("validates and normalises supplier fields", () => {
    const v = supplierSchema.parse({ ...base, gstin: "27aapfu0939f1zv", paymentTermsDays: "45", creditLimit: "50,000", bankIfsc: "hdfc0001234", bankAccountNumber: "5010 0234 5643 21" });
    expect(v).toMatchObject({ phone: "+919123456789", gstin: "27AAPFU0939F1ZV", paymentTermsDays: 45, creditLimit: 50_000_00, bankIfsc: "HDFC0001234", bankAccountNumber: "50100234564321" });
    expect(supplierSchema.safeParse({ ...base, gstin: "27AAPFU0939F1ZA" }).success).toBe(false);
    expect(supplierSchema.safeParse({ ...base, bankIfsc: "HDFC1234" }).success).toBe(false);
    expect(supplierSchema.safeParse({ ...base, phone: "" }).success).toBe(false);
  });
});
