import { describe, expect, it } from "vitest";
import {
  displayStatus,
  distributeDiscount,
  estimateLabel,
  estimateSchema,
  estimateView,
  formLines,
  isInterState,
  parseDiscount,
  priceEstimate,
  resolveDiscount,
  type EstimateInput,
  type EstimateLineDraft,
} from "@bms-carvolf/core/features/estimates/schemas";

const line = (kind: EstimateLineDraft["kind"], unitPrice: number, taxRate = 1800, quantity = "1"): EstimateLineDraft => ({
  kind,
  garageServiceId: null,
  partId: kind === "part" ? "00000000-0000-4000-8000-000000000001" : null,
  description: kind,
  quantity,
  unitPrice,
  taxRate,
  minutes: null,
});

describe("distributeDiscount", () => {
  it("splits pro rata and sums exactly", () => {
    expect(distributeDiscount([1000_00, 3000_00], 400_00)).toEqual([100_00, 300_00]);
    const shares = distributeDiscount([333, 333, 334], 100);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100);
    expect(shares).toEqual([33, 33, 34]);
  });

  it("gives leftover paise to the largest remainders, earlier lines on ties", () => {
    // 100 over three equal lines: 33.33 each → one extra paisa to the first.
    expect(distributeDiscount([500, 500, 500], 100)).toEqual([34, 33, 33]);
    // 10 over 1:1:1:7 → 1, 1, 1, 7 exact.
    expect(distributeDiscount([100, 100, 100, 700], 10)).toEqual([1, 1, 1, 7]);
  });

  it("never discounts a line below zero and caps at the subtotal", () => {
    expect(distributeDiscount([100, 0, 50], 500)).toEqual([100, 0, 50]);
    expect(distributeDiscount([0, 0], 100)).toEqual([0, 0]);
    expect(distributeDiscount([100, 200], 0)).toEqual([0, 0]);
  });

  it("stays exact for large amounts", () => {
    const grosses = [9_99_99_999_99, 1_23_45_678_91, 7];
    const shares = distributeDiscount(grosses, 12_345_67);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(12_345_67);
    shares.forEach((s, i) => expect(s).toBeLessThanOrEqual(grosses[i]!));
  });
});

describe("discount input", () => {
  it("parses rupees and percentages", () => {
    expect(parseDiscount("amount", "")).toBe(0);
    expect(parseDiscount("amount", "₹1,250.50")).toBe(1250_50);
    expect(parseDiscount("percent", "7.5")).toBe(750);
    expect(parseDiscount("percent", "101")).toBeNull();
    expect(parseDiscount("amount", "abc")).toBeNull();
  });

  it("resolves a percentage to paise and caps at the subtotal", () => {
    expect(resolveDiscount(1999_99, "percent", "10")).toBe(200_00); // 19999.9 rounds to the paisa
    expect(resolveDiscount(500_00, "amount", "800")).toBe(500_00);
  });
});

describe("priceEstimate", () => {
  it("charges GST on the discounted value and totals with round-off", () => {
    const lines = [line("service", 1000_00, 1800), line("part", 1450_00, 2800, "2"), line("other", 100_00, 1800)];
    const p = priceEstimate(lines, { discount: 400_00, withGst: true, interState: false });
    // Gross: 1000 + 2900 + 100 = 4000. Discount 400 → 100, 290, 10.
    expect(p.lines.map((l) => l.discount)).toEqual([100_00, 290_00, 10_00]);
    expect(p.lines.map((l) => l.taxableAmount)).toEqual([900_00, 2610_00, 90_00]);
    expect(p.lines.map((l) => l.taxAmount)).toEqual([162_00, 730_80, 16_20]);
    expect(p.totals.subtotal).toBe(4000_00);
    expect(p.totals.discount).toBe(400_00);
    expect(p.totals.taxTotal).toBe(909_00);
    expect(p.totals.cgst + p.totals.sgst).toBe(909_00);
    expect(p.totals.total).toBe(4509_00);
    expect(p.buckets).toEqual({ labour: 1000_00, parts: 2900_00, other: 100_00 });
  });

  it("uses IGST between states and nothing without GST", () => {
    const lines = [line("labour", 333_33, 1800)];
    const inter = priceEstimate(lines, { discount: 0, withGst: true, interState: true });
    expect(inter.totals.igst).toBe(60_00);
    expect(inter.totals.cgst).toBe(0);
    expect(inter.totals.roundOff).toBe(-33); // 393.33 → 393.00
    const none = priceEstimate(lines, { discount: 0, withGst: false, interState: false });
    expect(none.lines[0]!.chargedRate).toBe(0);
    expect(none.totals.taxTotal).toBe(0);
    expect(none.totals.total).toBe(333_00);
  });

  it("handles decimal quantities", () => {
    const p = priceEstimate([line("part", 520_00, 1800, "3.5")], { discount: 0, withGst: true, interState: false });
    expect(p.totals.subtotal).toBe(1820_00);
    expect(p.totals.taxTotal).toBe(327_60);
  });
});

describe("estimate form schema", () => {
  const base: EstimateInput = {
    services: [{ custom: true, garageServiceId: "", description: "Wheel alignment", minutes: "45", unitPrice: "500", taxRate: "1800" }],
    parts: [{ partId: "00000000-0000-4000-8000-000000000001", description: "Brake pads — front", quantity: "2", unitPrice: "1450", taxRate: "2800" }],
    charges: [{ kind: "labour", description: "Brake service labour", unitPrice: "600", taxRate: "1800" }],
    discountMode: "amount",
    discountValue: "100",
    withGst: true,
    notes: "",
    intent: "draft",
  };

  it("parses to paise and orders lines services, parts, charges", () => {
    const v = estimateSchema.parse(base);
    const lines = formLines(v);
    expect(lines.map((l) => l.kind)).toEqual(["service", "part", "labour"]);
    expect(lines[0]).toMatchObject({ unitPrice: 500_00, minutes: 45, garageServiceId: null });
    expect(lines[1]).toMatchObject({ quantity: "2", unitPrice: 1450_00, taxRate: 2800 });
  });

  it("rejects an empty estimate, duplicate parts and a discount above the subtotal", () => {
    expect(estimateSchema.safeParse({ ...base, services: [], parts: [], charges: [] }).success).toBe(false);
    expect(estimateSchema.safeParse({ ...base, parts: [base.parts[0]!, base.parts[0]!] }).success).toBe(false);
    const tooMuch = estimateSchema.safeParse({ ...base, discountValue: "999999" });
    expect(tooMuch.success).toBe(false);
    expect(tooMuch.error?.issues[0]?.path).toEqual(["discountValue"]);
  });

  it("requires a catalogue pick for non-custom services", () => {
    const r = estimateSchema.safeParse({ ...base, services: [{ ...base.services[0]!, custom: false, garageServiceId: "" }] });
    expect(r.success).toBe(false);
  });
});

describe("helpers", () => {
  it("compares GSTIN state codes", () => {
    expect(isInterState("27AAPFU0939F1ZV", "27AAACR5055K1Z5")).toBe(false);
    expect(isInterState("08AAPFU0939F1ZV", "27AAACR5055K1Z5")).toBe(true);
    expect(isInterState(null, "27AAACR5055K1Z5")).toBe(false);
  });

  it("derives Expired from validity", () => {
    const now = new Date("2026-11-14T10:00:00Z");
    expect(displayStatus({ status: "sent", validUntil: "2026-11-13T10:00:00Z" }, now)).toBe("expired");
    expect(displayStatus({ status: "sent", validUntil: "2026-11-20T10:00:00Z" }, now)).toBe("sent");
    expect(displayStatus({ status: "approved", validUntil: "2026-11-01T10:00:00Z" }, now)).toBe("approved");
  });

  it("opens the list on Open unless the URL names a view", () => {
    expect(estimateView(undefined)).toBe("open");
    expect(estimateView("paid")).toBe("open");
    expect(estimateView("approved")).toBe("approved");
    expect(estimateView("all")).toBe("all");
  });

  it("labels versions", () => {
    expect(estimateLabel("EST-0012", 1)).toBe("EST-0012");
    expect(estimateLabel("EST-0012", 3)).toBe("EST-0012 v3");
  });
});
