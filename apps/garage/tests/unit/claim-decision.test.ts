import { describe, expect, it } from "vitest";
import { bodyWork, withPanel } from "@bms-carvolf/core/config/body-panels";
import { canDecide, claimDecisionSchema, decisionStatus, decisionTotals, standingApproval, type DecidableLine, type DecidedLine } from "@bms-carvolf/core/features/claims/schemas";
import { estimateSchema, formLines, type EstimateInput } from "@bms-carvolf/core/features/estimates/schemas";

const line = (over: Partial<DecidableLine> = {}): DecidableLine => ({ lineRef: "a", description: "Paint", panel: "bonnet", bodyAction: "paint", quantity: "1.000", unitPrice: 5000_00, taxableAmount: 4500_00, ...over });
const decided = (over: Partial<DecidedLine> = {}): DecidedLine => ({ ...line(), approved: 3000_00, note: null, ...over });

describe("the insurer's approval of a line", () => {
  it("stands while the line is what they saw, whatever it is called", () => {
    expect(standingApproval(line(), [decided()])).toBe(3000_00);
    expect(standingApproval(line({ quantity: "1", description: "Paint, two coats" }), [decided()])).toBe(3000_00);
    expect(standingApproval(line(), [decided({ approved: 0 })])).toBe(0);
  });

  it("lapses when the panel, work, quantity, price or discounted amount changes", () => {
    for (const over of [{ panel: "roof" }, { bodyAction: "replace" }, { quantity: "2" }, { unitPrice: 5001_00 }, { taxableAmount: 4499_99 }]) expect(standingApproval(line(over), [decided()]), JSON.stringify(over)).toBeNull();
    expect(standingApproval(line({ lineRef: "b" }), [decided()])).toBeNull();
    expect(standingApproval(line({ lineRef: null }), [decided()])).toBeNull();
  });

  it("adds up, leaving undecided lines to the customer", () => {
    const lines = [line(), line({ lineRef: "new", taxableAmount: 1000_00 })];
    expect(decisionTotals(lines, [decided()])).toEqual({ total: 5500_00, approved: 3000_00, notApproved: 2500_00, waiting: [lines[1]] });
  });

  it("gives the claim its status from the amounts", () => {
    const of = (...a: [number, number][]) => decisionStatus(a.map(([approved, taxableAmount]) => ({ approved, taxableAmount })));
    expect(of([10, 10], [5, 5])).toBe("approved");
    expect(of([10, 10], [0, 5])).toBe("partly_approved");
    expect(of([0, 10], [0, 5])).toBe("rejected");
    // A free line (under warranty, say) is neither a yes nor a no.
    expect(of([0, 10], [0, 0])).toBe("rejected");
    expect(of([10, 10], [0, 0])).toBe("approved");
    expect(["intimated", "survey_pending", "estimate_sent", "approved", "rejected", "re_inspection"].filter((s) => canDecide(s as never))).toEqual(["estimate_sent", "approved", "rejected", "re_inspection"]);
  });

  it("needs an amount for every line: blank isn't zero", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const parse = (approved: string) => claimDecisionSchema.safeParse({ estimateId: id, lines: [{ lineRef: id, approved, note: "" }] });
    expect(parse("").success).toBe(false);
    expect(parse("-5").success).toBe(false);
    expect(parse("1,250.50").data?.lines[0]!.approved).toBe(1250_50);
    expect(parse("0").data?.lines[0]!.approved).toBe(0);
  });
});

describe("panels on an estimate", () => {
  const charge = (over: object = {}) => ({ kind: "labour" as const, description: "Paint", unitPrice: "100", taxRate: "1800", ...over });
  const input = (charges: EstimateInput["charges"]): EstimateInput => ({ services: [], parts: [], charges, discountMode: "amount", discountValue: "", withGst: true, notes: "", intent: "draft" });

  it("allows the same work on two panels, never twice on one", () => {
    expect(estimateSchema.safeParse(input([charge({ panel: "bonnet" }), charge({ panel: "roof" })])).success).toBe(true);
    expect(estimateSchema.safeParse(input([charge({ panel: "roof" }), charge({ panel: "roof" })])).success).toBe(false);
    expect(estimateSchema.safeParse(input([charge(), charge()])).success).toBe(false);
    expect(estimateSchema.safeParse(input([charge({ panel: "wing" as never })])).success).toBe(false);
  });

  it("leaves lines without a panel exactly as they were", () => {
    const v = estimateSchema.parse(input([charge({ panel: "", bodyAction: "" })]));
    expect(formLines(v)).toEqual([{ kind: "labour", garageServiceId: null, partId: null, description: "Paint", quantity: "1", unitPrice: 100_00, taxRate: 1800, minutes: null }]);
  });

  it("reads well on documents, within 200 characters", () => {
    expect(bodyWork({ panel: "front_bumper", bodyAction: "replace" })).toBe("Front Bumper · Replace");
    expect(bodyWork({ panel: null, bodyAction: null })).toBeNull();
    expect(withPanel("Paint", "roof")).toBe("Paint (Roof)");
    expect(withPanel("Paint", null)).toBe("Paint");
    expect(withPanel("x".repeat(200), "quarter_right")).toHaveLength(200);
  });
});
