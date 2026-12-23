/*
 * Which batches a movement takes from or adds to. Pure; quantities are thousandths (lib/quantity.ts).
 *
 * A part's batches always add up to its stock at the branch. Stock nobody gave a number or an expiry
 * sits in one unnumbered batch, the only one that can go below zero: a job card closed before its
 * part arrived used something, from no batch anyone knows.
 */

export type BatchKey = { batchNo: string | null; expiresOn: string | null };
export type Batch = BatchKey & { id: string | null; onHand: number; expired: boolean };
/** One batch's share of a movement; signed like the movement. */
export type BatchPart = { batch: Batch; quantity: number };

export type TakeRules = {
  /** Goods for use or sale: expired batches are skipped. Writing off or returning may take them. */
  forUse: boolean;
  /** Someone with the right has said to use expired stock. It is still taken last. */
  allowExpired?: boolean;
  /** Take more than there is: the rest comes off the unnumbered batch. */
  mayGoShort?: boolean;
  /** Batches to take from first, by id: what is going back to a supplier came in on them. */
  prefer?: string[];
  /** Batches the person picked, by id. They must cover the whole quantity. */
  chosen?: { batchId: string; quantity: number }[];
};

/** `expired`: what is there can't be used without someone's say-so. `chosen`: the batches picked don't work. */
export class BatchError extends Error {
  constructor(
    readonly kind: "expired" | "chosen",
    message: string,
    /** Expired stock standing in the way, in thousandths. */
    readonly quantity = 0,
  ) {
    super(message);
    this.name = "BatchError";
  }
}

const isUnnumbered = (b: BatchKey) => b.batchNo === null && b.expiresOn === null;
export const unnumbered = (batches: Batch[]): Batch => batches.find(isUnnumbered) ?? { id: null, batchNo: null, expiresOn: null, onHand: 0, expired: false };
const total = (batches: Batch[]) => batches.reduce((n, b) => n + b.onHand, 0);

/** Earliest expiry first; batches without one last. Callers list batches oldest first, which settles ties. */
export const byExpiry = (batches: Batch[]) =>
  batches
    .map((b, i) => ({ b, i }))
    .sort((x, y) => (x.b.expiresOn === y.b.expiresOn ? x.i - y.i : x.b.expiresOn === null ? 1 : y.b.expiresOn === null ? -1 : x.b.expiresOn < y.b.expiresOn ? -1 : 1))
    .map(({ b }) => b);

/**
 * What it takes to make the batches add up to the stock: everything unnumbered when a part first
 * keeps batches, nothing at all from then on. Stock missing from the batches was used from the
 * earliest expiry.
 */
export function reconcile(batches: Batch[], onHand: number): BatchPart[] {
  const gap = onHand - total(batches);
  if (gap > 0) return [{ batch: unnumbered(batches), quantity: gap }];
  return gap < 0 ? take(batches, -gap, { forUse: false, mayGoShort: true }) : [];
}

/** Goods out. Returns negative quantities that add up to the whole movement. */
export function take(batches: Batch[], milli: number, rules: TakeRules): BatchPart[] {
  if (rules.chosen) return takeChosen(batches, milli, rules);
  const sorted = byExpiry(batches.filter((b) => b.onHand > 0));
  const first = (b: Batch) => b.id !== null && Boolean(rules.prefer?.includes(b.id));
  const inOrder = [...sorted.filter(first), ...sorted.filter((b) => !first(b))];
  const fresh = inOrder.filter((b) => !b.expired);
  // Allowed expired stock is still taken last, unless it is the very batch asked for.
  const usable = !rules.forUse ? inOrder : rules.allowExpired ? [...inOrder.filter(first), ...fresh.filter((b) => !first(b)), ...inOrder.filter((b) => b.expired && !first(b))] : fresh;
  const out: BatchPart[] = [];
  let left = milli;
  for (const batch of usable) {
    if (left === 0) break;
    const q = Math.min(batch.onHand, left);
    out.push({ batch, quantity: -q });
    left -= q;
  }
  if (left === 0) return out;
  if (rules.mayGoShort) return merge([...out, { batch: unnumbered(batches), quantity: -left }]);
  throw new BatchError("expired", "The rest of this part has expired.", total(inOrder.filter((b) => b.expired)));
}

function takeChosen(batches: Batch[], milli: number, rules: TakeRules): BatchPart[] {
  const parts = rules.chosen!.filter((c) => c.quantity !== 0).map((c) => {
    const batch = batches.find((b) => b.id === c.batchId);
    if (!batch) throw new BatchError("chosen", "A batch picked here no longer exists.");
    if (c.quantity < 0 || c.quantity > batch.onHand) throw new BatchError("chosen", `${batch.batchNo ? `Batch ${batch.batchNo}` : "The unnumbered batch"} doesn't have that much.`);
    if (rules.forUse && batch.expired && !rules.allowExpired) throw new BatchError("expired", `${batch.batchNo ? `Batch ${batch.batchNo}` : "This batch"} has expired.`, batch.onHand);
    return { batch, quantity: -c.quantity };
  });
  if (new Set(parts.map((p) => p.batch)).size !== parts.length) throw new BatchError("chosen", "A batch is picked twice.");
  if (parts.reduce((n, p) => n - p.quantity, 0) !== milli) throw new BatchError("chosen", "The batches picked don't add up to the quantity.");
  return parts;
}

/**
 * Goods in. They first pay back what the unnumbered batch owes, then go to the batches they came
 * from (`back`, for goods returning), and the rest to the batch they arrived in, if one was given.
 */
export function put(batches: Batch[], milli: number, into: BatchKey | null, back: (BatchKey & { quantity: number })[] = []): BatchPart[] {
  const find = (k: BatchKey): Batch => batches.find((b) => b.batchNo === k.batchNo && b.expiresOn === k.expiresOn) ?? { ...k, id: null, onHand: 0, expired: false };
  const none = unnumbered(batches);
  const out: BatchPart[] = [];
  let left = milli;
  const add = (batch: Batch, most: number) => {
    const q = Math.min(most, left);
    if (q > 0) out.push({ batch, quantity: q });
    left -= Math.max(q, 0);
  };
  add(none, -none.onHand);
  for (const b of back) add(find(b), b.quantity);
  add(into ? find(into) : none, left);
  return merge(out);
}

/** One entry per batch. */
function merge(parts: BatchPart[]): BatchPart[] {
  const out: BatchPart[] = [];
  for (const p of parts) {
    const same = out.find((x) => x.batch.batchNo === p.batch.batchNo && x.batch.expiresOn === p.batch.expiresOn);
    if (same) same.quantity += p.quantity;
    else out.push({ ...p });
  }
  return out.filter((p) => p.quantity !== 0);
}
