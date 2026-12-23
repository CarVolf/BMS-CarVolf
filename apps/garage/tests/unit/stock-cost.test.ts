import { describe, expect, it } from "vitest";
import { STOCK_COST_ENABLED } from "@bms-carvolf/config/inventory";
import { costIn, costOut, startCost, type StockCost } from "@bms-carvolf/core/lib/stock-cost";

const q = (units: number) => Math.round(units * 1000);
const none: StockCost = { value: 0, unit: null };

describe("average cost", () => {
  it("stays locked until CarVolf-API moves stock with the same rules", () => {
    expect(STOCK_COST_ENABLED).toBe(false);
  });

  it("averages what was paid: 10 at ₹50 and 10 at ₹60 are 20 at ₹55", () => {
    const a = costIn(none, 0, q(10), { unit: 50_00 });
    const b = costIn(a.after, q(10), q(10), { unit: 60_00 });
    expect(b.after).toEqual({ value: 1100_00, unit: 55_00 });
    const c = costOut(b.after, q(20), q(5));
    expect(c).toEqual({ after: { value: 825_00, unit: 55_00 }, moved: { value: -275_00, unit: 55_00 } });
    // Without a price, goods come in at the average and leave it alone.
    expect(costIn(c.after, q(15), q(1), null).after).toEqual({ value: 880_00, unit: 55_00 });
  });

  it("leaves nothing behind when the last unit goes, however it rounded", () => {
    let c = costIn(none, 0, q(3), { total: 100_00 }).after; // 3333.33… paise each
    const out: number[] = [];
    for (const left of [3, 2, 1]) {
      const r = costOut(c, q(left), q(1));
      out.push(r.moved.value!);
      c = r.after;
    }
    expect(out).toEqual([-33_33, -33_34, -33_33]);
    expect(c).toEqual({ value: 0, unit: 33_33 }); // the average is remembered
    expect(costIn(c, 0, q(2), null).after).toEqual({ value: 66_66, unit: 33_33 });
  });

  it("costs what was used before it arrived, and settles it with the next receipt", () => {
    const start: StockCost = { value: 50_00, unit: 50_00 };
    const short = costOut(start, q(1), q(3)); // one in stock, three fitted
    expect(short.after).toEqual({ value: -100_00, unit: 50_00 });
    const part = costIn(short.after, q(-2), q(1), { unit: 60_00 });
    expect(part.after).toEqual({ value: -60_00, unit: 60_00 });
    const settled = costIn(part.after, q(-1), q(5), { unit: 60_00 });
    expect(settled.after).toEqual({ value: 240_00, unit: 60_00 });
    expect(costIn(part.after, q(-1), q(1), { unit: 60_00 }).after.value).toBe(0);
  });

  it("starts from the purchase price, and leaves stock with no price uncosted until one is known", () => {
    const unset: StockCost = { value: null, unit: null };
    expect(startCost(unset, q(2.5), 400_00)).toEqual({ value: 1000_00, unit: 400_00 });
    const unknown = startCost(unset, q(4), null);
    expect(unknown).toEqual(unset);
    expect(costOut(unknown, q(4), q(1))).toEqual({ after: unset, moved: { value: null, unit: null } });
    expect(costIn(unknown, q(4), q(1), null).after).toEqual(unset);
    // The first price covers what was already there, instead of averaging it with zero.
    expect(costIn(unknown, q(4), q(1), { unit: 60_00 }).after).toEqual({ value: 300_00, unit: 60_00 });
    // Free goods are a price: they bring the average down.
    expect(costIn({ value: 100_00, unit: 50_00 }, q(2), q(2), { unit: 0 }).after).toEqual({ value: 100_00, unit: 25_00 });
    // A price added to the part after it ran out.
    expect(startCost({ value: 0, unit: null }, 0, 70_00)).toEqual({ value: 0, unit: 70_00 });
  });

  it("is exact for amounts past what JavaScript numbers can multiply", () => {
    const c: StockCost = { value: 900_000_000_000_01, unit: 9_000_00 };
    expect(costOut(c, q(100_000_000), q(33_333_333)).after.value).toBe(60_000_000_300_001);
  });

  it("never strays from the exact average by more than rounding, over long random runs", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 40; run++) {
      let c: StockCost = none;
      let on = 0;
      let exact = 0;
      for (let i = 1; i <= 300; i++) {
        if (on === 0 || rnd(2)) {
          const m = 1 + rnd(9000);
          const unit = 1000 + rnd(9000);
          c = costIn(c, on, m, { unit }).after;
          exact += (m * unit) / 1000;
          on += m;
        } else {
          const m = rnd(5) === 0 ? on : 1 + rnd(on);
          c = costOut(c, on, m).after;
          exact -= (exact * m) / on;
          on -= m;
        }
        if (on === 0) {
          expect(c.value).toBe(0);
          exact = 0;
        } else expect(Math.abs(c.value! - exact)).toBeLessThanOrEqual(i);
      }
    }
  });
});
