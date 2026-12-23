import { describe, expect, it } from "vitest";
import { BATCHES_ENABLED } from "@bms-carvolf/config/inventory";
import { BatchError, byExpiry, put, reconcile, take, type Batch, type BatchPart } from "@bms-carvolf/core/lib/stock-batches";

const b = (id: string, onHand: number, expiresOn: string | null = null, expired = false): Batch => ({ id, batchNo: id === "none" ? null : id, expiresOn, onHand, expired });
const shape = (parts: BatchPart[]) => parts.map((p) => [p.batch.id ?? `new ${p.batch.batchNo}`, p.quantity]);
const use = { forUse: true };

describe("choosing batches", () => {
  it("stays locked until CarVolf-API picks batches with the same rules", () => {
    expect(BATCHES_ENABLED).toBe(false);
  });

  it("uses the earliest expiry first, then the oldest, and stock without an expiry last", () => {
    const all = [b("none", 5), b("C", 5, "2027-06-01"), b("A", 2, "2027-01-01"), b("B", 2, "2027-01-01")];
    expect(byExpiry(all).map((x) => x.id)).toEqual(["A", "B", "C", "none"]);
    expect(shape(take(all, 3, use))).toEqual([["A", -2], ["B", -1]]);
    expect(shape(take(all, 14, use))).toEqual([["A", -2], ["B", -2], ["C", -5], ["none", -5]]);
  });

  it("skips expired stock for use, and says so when nothing else is left", () => {
    const all = [b("OLD", 4, "2026-01-01", true), b("A", 2, "2027-01-01")];
    expect(shape(take(all, 2, use))).toEqual([["A", -2]]);
    expect(() => take(all, 3, use)).toThrow(BatchError);
    // Allowed: still the good stock first.
    expect(shape(take(all, 3, { forUse: true, allowExpired: true }))).toEqual([["A", -2], ["OLD", -1]]);
    // Writing off takes the expired stock first, which is usually why.
    expect(shape(take(all, 3, { forUse: false }))).toEqual([["OLD", -3]]);
  });

  it("takes the batches picked, and refuses a pick that doesn't work", () => {
    const all = [b("OLD", 4, "2026-01-01", true), b("A", 2, "2027-01-01"), b("B", 2)];
    const pick = (...c: [string, number][]) => c.map(([batchId, quantity]) => ({ batchId, quantity }));
    expect(shape(take(all, 3, { forUse: true, chosen: pick(["B", 2], ["A", 1]) }))).toEqual([["B", -2], ["A", -1]]);
    expect(() => take(all, 3, { forUse: true, chosen: pick(["B", 2]) })).toThrow(/don't add up/);
    expect(() => take(all, 3, { forUse: true, chosen: pick(["B", 3]) })).toThrow(/doesn't have that much/);
    expect(() => take(all, 2, { forUse: true, chosen: pick(["B", 1], ["B", 1]) })).toThrow(/picked twice/);
    expect(() => take(all, 1, { forUse: true, chosen: pick(["X", 1]) })).toThrow(/no longer exists/);
    expect(() => take(all, 1, { forUse: true, chosen: pick(["OLD", 1]) })).toThrow(/Batch OLD has expired/);
    expect(shape(take(all, 1, { forUse: true, allowExpired: true, chosen: pick(["OLD", 1]) }))).toEqual([["OLD", -1]]);
  });

  it("owes from the unnumbered batch when more is used than there is, and pays that back first", () => {
    const short = take([b("A", 2, "2027-01-01")], 5, { forUse: true, mayGoShort: true });
    expect(shape(short)).toEqual([["A", -2], ["new null", -3]]);
    const owing = [b("A", 0, "2027-01-01"), b("none", -3)];
    expect(shape(put(owing, 5, { batchNo: "B", expiresOn: "2027-09-01" }))).toEqual([["none", 3], ["new B", 2]]);
    expect(shape(put(owing, 2, { batchNo: "B", expiresOn: null }))).toEqual([["none", 2]]);
  });

  it("puts goods back in the batches they left, and the rest unnumbered", () => {
    const all = [b("A", 0, "2027-01-01")];
    expect(shape(put(all, 5, null, [{ batchNo: "A", expiresOn: "2027-01-01", quantity: 3 }]))).toEqual([["A", 3], ["new null", 2]]);
    // The same number with another expiry is another batch.
    expect(shape(put(all, 1, { batchNo: "A", expiresOn: "2028-01-01" }))).toEqual([["new A", 1]]);
  });

  it("makes batches add up to the stock", () => {
    expect(shape(reconcile([], 7))).toEqual([["new null", 7]]);
    expect(reconcile([b("A", 7)], 7)).toEqual([]);
    expect(shape(reconcile([b("A", 4, "2027-01-01"), b("none", 3)], 5))).toEqual([["A", -2]]);
    expect(shape(reconcile([], -2))).toEqual([["new null", -2]]);
  });
});
