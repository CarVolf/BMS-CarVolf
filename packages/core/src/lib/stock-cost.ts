/*
 * What stock cost: a weighted average per part and branch. Pure integer maths, in paise and
 * thousandths of a unit (lib/quantity.ts).
 *
 * The total value is what is kept, so rounding can't drift: a movement out takes its share, and the
 * last unit takes whatever is left. The average is kept beside it, for stock that has run out.
 *
 * Below zero (a job card closed before its part arrived) the value is negative: what was used is
 * costed at the last average, and the next receipt settles the difference.
 */

/** `value` null: not costed yet. It is then worth on hand × the part's purchase price. */
export type StockCost = { value: number | null; unit: number | null };
/** What one movement added to the value (negative going out), and its cost per unit. */
export type MovedCost = { value: number | null; unit: number | null };
/** What arrives cost: per unit, or in total for goods coming back at the cost they left at. */
export type CostIn = { unit: number } | { total: number };

/** a × b ÷ d, rounded half away from zero. Exact: a value times a quantity can pass 2^53. */
export function mulDiv(a: number, b: number, d: number): number {
  const n = BigInt(a) * BigInt(b);
  const div = BigInt(d);
  const zero = BigInt(0);
  const two = BigInt(2);
  const neg = n < zero !== div < zero;
  const abs = n < zero ? -n : n;
  const absDiv = div < zero ? -div : div;
  const q = (abs * two + absDiv) / (absDiv * two);
  return Number(neg ? -q : q);
}

/** Paise for a quantity (thousandths) at a price per unit. */
export const costOf = (milli: number, unit: number) => mulDiv(milli, unit, 1000);

/** Stock not costed yet starts at the part's purchase price; without one it stays uncosted. */
export function startCost(c: StockCost, onHand: number, purchasePrice: number | null): StockCost {
  if (c.value !== null) return { value: c.value, unit: c.unit ?? purchasePrice };
  if (purchasePrice === null) return onHand === 0 ? { value: 0, unit: c.unit } : { value: null, unit: null };
  return { value: costOf(onHand, purchasePrice), unit: purchasePrice };
}

/** Goods in. Without a price they come in at the last average, which leaves the average as it is. */
export function costIn(c: StockCost, onHand: number, milli: number, price: CostIn | null): { after: StockCost; moved: MovedCost } {
  const after = onHand + milli;
  const cost = price ?? (c.unit === null ? null : { unit: c.unit });
  if (cost === null) {
    // Nothing known: what is there now can't be valued either.
    return { after: { value: after === 0 ? 0 : null, unit: null }, moved: { value: null, unit: null } };
  }
  const unit = "unit" in cost ? cost.unit : mulDiv(cost.total, 1000, milli);
  // The first known price also covers uncosted stock, and what a deficit already used is settled at it.
  const restated = c.value === null || onHand < 0;
  const value = after === 0 ? 0 : restated ? costOf(after, unit) : c.value! + ("unit" in cost ? costOf(milli, unit) : cost.total);
  const average = after > 0 && !restated ? mulDiv(value, 1000, after) : unit;
  return { after: { value, unit: average }, moved: { value: value - (c.value ?? 0), unit } };
}

/** Goods out, at the average. The average itself doesn't change. */
export function costOut(c: StockCost, onHand: number, milli: number): { after: StockCost; moved: MovedCost } {
  const after = onHand - milli;
  if (c.value === null || (c.unit === null && after !== 0)) return { after: { value: after === 0 ? 0 : null, unit: c.unit }, moved: { value: null, unit: null } };
  const value = after === 0 ? 0 : after < 0 ? costOf(after, c.unit!) : c.value - mulDiv(c.value, milli, onHand);
  return { after: { value, unit: c.unit }, moved: { value: value - c.value, unit: c.unit } };
}
