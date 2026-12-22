import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { branch, part, stockCount, stockCountLine, user, workOrderLine } from "@bms-carvolf/database/schema";
import type { Tx } from "../../../server/db/types";
import type { GarageContext } from "../../../server/auth/session";
import { logActivity } from "../../../server/audit";
import { allocateNumber } from "../../../server/db/sequence";
import { inBranches, scopeOf, type RecordScope } from "../../../server/db/record-scope";
import { applyCount, isStockTracked, lockStock, readLevel, StockError } from "../../../server/inventory/stock";
import { branchAllows } from "@bms-carvolf/authorization/access";
import { fromMilli, toMilli } from "../../../lib/quantity";
import { addJobEvent } from "../../jobs/events";
import { fillWaitingSheets, lockSheetsForCount, refreshWorkOrder } from "../../job-sheets/service";
import { notify } from "../../notifications/notify";

/*
 * Stock counts: start, enter, submit, then approve or send back.
 *
 * Stock keeps moving while people count. Each line stores what the system had when it was entered,
 * and approving applies the difference, so a sale made after the shelf was counted isn't undone.
 * "Counted" is everything on the shelf, parts held for job cards included.
 *
 * When a count finds fewer than job cards hold, the newest cards give up their hold and wait for
 * parts again: the shelf is the truth. Parts nobody entered are left as they are.
 *
 * Every function runs in the caller's transaction, after the action has checked the right: edit to
 * count, submit and cancel, settings to approve or send back.
 */

export type CountActor = Pick<GarageContext, "user" | "garage" | "staff"> & { branches?: GarageContext["branches"] };
export type StockCountRow = typeof stockCount.$inferSelect;
export type StockCountStatus = StockCountRow["status"];

export class StockCountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StockCountError";
  }
}

/** Someone else has counted this part since the person's screen loaded; entering it again replaces theirs. */
export class CountedByOtherError extends StockCountError {
  constructor(
    readonly counted: string,
    readonly by: string,
  ) {
    super(`${by} counted ${counted}. Enter your figure again to replace it.`);
    this.name = "CountedByOtherError";
  }
}

const STATUS_WORD: Record<StockCountStatus, string> = { counting: "still being counted", submitted: "waiting for approval", approved: "already approved", cancelled: "cancelled" };

/** Locks the count, limited to the person's branches like every other record. `share` lets several people enter lines at once. */
async function lockCount(tx: Tx, scope: RecordScope, id: string, mode: "update" | "share" = "update"): Promise<StockCountRow> {
  const { garageId, branchIds } = scopeOf(scope);
  const [row] = await tx
    .select()
    .from(stockCount)
    .where(and(eq(stockCount.id, id), eq(stockCount.garageId, garageId), inBranches(stockCount.branchId, branchIds)))
    .for(mode);
  if (!row) throw new StockCountError("This stock count no longer exists.");
  return row;
}

function expectStatus(c: StockCountRow, ...allowed: StockCountStatus[]) {
  if (!allowed.includes(c.status)) throw new StockCountError(`${c.number} is ${STATUS_WORD[c.status]}.`);
}

/**
 * Start a count at a branch: every part, or the chosen categories. A garage that doesn't count
 * stock yet can only prepare its opening count; it is applied when CarVolf turns Track Inventory on.
 */
export async function startStockCount(tx: Tx, ctx: CountActor, input: { branchId: string; categories?: string[]; note?: string | null }): Promise<{ id: string; number: string; kind: StockCountRow["kind"] }> {
  const g = ctx.garage.id;
  const mine = ctx.branches?.find((b) => b.id === input.branchId);
  if (ctx.branches && (!mine || !branchAllows(mine, "inventory"))) throw new StockCountError("Choose one of your branches that keeps stock.");
  // Locking the branch makes two people starting at once see each other, instead of a database error.
  const [b] = await tx
    .select({ id: branch.id, name: branch.name })
    .from(branch)
    .where(and(eq(branch.id, input.branchId), eq(branch.garageId, g), eq(branch.status, "active"), isNull(branch.deletedAt)))
    .for("update");
  if (!b) throw new StockCountError("This branch no longer exists.");
  const [open] = await tx
    .select({ number: stockCount.number })
    .from(stockCount)
    .where(and(eq(stockCount.garageId, g), eq(stockCount.branchId, b.id), inArray(stockCount.status, ["counting", "submitted"])));
  if (open) throw new StockCountError(`${open.number} is still open at ${b.name}. Finish or cancel it first.`);

  const categories = [...new Set((input.categories ?? []).map((c) => c.trim()).filter(Boolean))].sort();
  const tracked = await isStockTracked(tx, g);
  // An opening count covers the whole store: a part left out would start at zero without anyone looking.
  if (!tracked && categories.length) throw new StockCountError("The first count covers every part. Start it without choosing categories.");
  const kind = !tracked ? "opening" : categories.length ? "partial" : "full";
  const number = await allocateNumber(tx, { garageId: g, garageCode: ctx.garage.code, kind: "stock_count" });
  const [row] = await tx
    .insert(stockCount)
    .values({ garageId: g, branchId: b.id, number, kind, categories: categories.length ? categories : null, note: input.note?.trim() || null, createdBy: ctx.user.id })
    .returning({ id: stockCount.id });
  await logActivity(tx, ctx, {
    action: "create",
    entityType: "stock_count",
    entityId: row!.id,
    summary: `Started stock count ${number} at ${b.name}${categories.length ? ` (${categories.join(", ")})` : ""}`,
  });
  return { id: row!.id, number, kind };
}

/** What someone other than this person has entered for the part, if anything. */
async function otherPersonsEntry(tx: Tx, ctx: CountActor, countId: string, partId: string): Promise<{ counted: string; by: string; part: string } | null> {
  const [row] = await tx
    .select({ counted: stockCountLine.counted, byId: stockCountLine.countedBy, by: user.name, part: part.name })
    .from(stockCountLine)
    .innerJoin(part, eq(part.id, stockCountLine.partId))
    .leftJoin(user, eq(user.id, stockCountLine.countedBy))
    .where(and(eq(stockCountLine.countId, countId), eq(stockCountLine.garageId, ctx.garage.id), eq(stockCountLine.partId, partId)));
  if (!row || row.byId === ctx.user.id) return null;
  return { counted: fromMilli(toMilli(row.counted)), by: row.by ?? "Someone else", part: row.part };
}

/**
 * Enter, or enter again, what is on the shelf for one part. Counting it again takes a fresh figure
 * from the system too. The line keeps who counted it and when, so only replacing someone else's
 * figure is logged. With `seen`
 * (what the person's screen showed), a figure someone else entered meanwhile isn't replaced unseen.
 */
export async function enterCount(tx: Tx, ctx: CountActor, countId: string, line: { partId: string; counted: string; note?: string | null; seen?: string | null }): Promise<{ onHand: string; difference: string }> {
  const g = ctx.garage.id;
  // Shared: people count side by side, while submitting waits for entries in progress.
  const c = await lockCount(tx, ctx, countId, "share");
  expectStatus(c, "counting");
  let counted: number;
  try {
    counted = toMilli(line.counted);
  } catch {
    throw new StockCountError("Enter the quantity as a number.");
  }
  if (counted < 0) throw new StockCountError("The quantity can't be below zero.");
  const [p] = await tx.select({ id: part.id, name: part.name, category: part.category }).from(part).where(and(eq(part.id, line.partId), eq(part.garageId, g), isNull(part.deletedAt)));
  if (!p) throw new StockCountError("This part is no longer in the catalogue.");
  if (c.categories && !c.categories.includes(p.category ?? "")) throw new StockCountError(`${p.name} isn't in the categories of this count.`);
  const other = await otherPersonsEntry(tx, ctx, c.id, p.id);
  if (line.seen !== undefined && other) {
    const shown = line.seen === null ? null : toMilli(line.seen);
    if (toMilli(other.counted) !== shown && toMilli(other.counted) !== counted) throw new CountedByOtherError(other.counted, other.by);
  }
  // An opening count has nothing to compare with: what is stored from before isn't trusted.
  const onHand = c.kind === "opening" ? "0" : (await readLevel(tx, { garageId: g, branchId: c.branchId, partId: p.id })).onHand;
  const values = { counted: fromMilli(counted), onHandWhenCounted: onHand, countedBy: ctx.user.id, countedAt: sql`clock_timestamp()`, note: line.note?.trim() || null };
  await tx
    .insert(stockCountLine)
    .values({ garageId: g, countId: c.id, partId: p.id, ...values })
    .onConflictDoUpdate({ target: [stockCountLine.countId, stockCountLine.partId], set: values });
  if (other && toMilli(other.counted) !== counted) {
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "stock_count",
      entityId: c.id,
      summary: `Replaced ${other.by}'s figure for ${p.name} in ${c.number}: ${other.counted} to ${fromMilli(counted)}`,
      before: { partId: p.id, counted: other.counted },
      after: { partId: p.id, counted: fromMilli(counted) },
    });
  }
  return { onHand, difference: fromMilli(counted - toMilli(onHand)) };
}

/** Take a part back out of the count, as if it hadn't been entered. Logged when someone else entered it. */
export async function removeCountLine(tx: Tx, ctx: CountActor, countId: string, partId: string): Promise<void> {
  const c = await lockCount(tx, ctx, countId, "share");
  expectStatus(c, "counting");
  const other = await otherPersonsEntry(tx, ctx, c.id, partId);
  await tx.delete(stockCountLine).where(and(eq(stockCountLine.countId, c.id), eq(stockCountLine.garageId, ctx.garage.id), eq(stockCountLine.partId, partId)));
  if (other) {
    await logActivity(tx, ctx, {
      action: "update",
      entityType: "stock_count",
      entityId: c.id,
      summary: `Cleared ${other.by}'s figure for ${other.part} in ${c.number}: ${other.counted}`,
      before: { partId, counted: other.counted },
      after: { partId, counted: null },
    });
  }
}

/**
 * Finished counting: nothing more can be entered until it is sent back. An opening count has no
 * approval of its own (CarVolf applies it with Track Inventory), so submitting it is the garage's
 * sign-off: `mayApprove` says whether this person can approve counts.
 */
export async function submitStockCount(tx: Tx, ctx: CountActor, countId: string, mayApprove = false): Promise<{ number: string; kind: StockCountRow["kind"]; lines: number }> {
  const c = await lockCount(tx, ctx, countId);
  expectStatus(c, "counting");
  if (c.kind === "opening" && !mayApprove) throw new StockCountError("A Garage Admin submits an opening count: it becomes the garage's starting stock.");
  const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(stockCountLine).where(and(eq(stockCountLine.countId, c.id), eq(stockCountLine.garageId, ctx.garage.id)))) as [{ n: number }];
  if (n === 0) throw new StockCountError("Enter at least one part before submitting.");
  await tx.update(stockCount).set({ status: "submitted", submittedBy: ctx.user.id, submittedAt: sql`now()` }).where(and(eq(stockCount.id, c.id), eq(stockCount.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "stock_count", entityId: c.id, summary: `Submitted stock count ${c.number} (${n} ${n === 1 ? "part" : "parts"})`, before: { status: c.status }, after: { status: "submitted" } });
  return { number: c.number, kind: c.kind, lines: n };
}

/** Back to counting, with what has been entered kept. */
export async function sendBackStockCount(tx: Tx, ctx: CountActor, countId: string, reason: string): Promise<{ number: string }> {
  const why = reason.trim();
  if (!why) throw new StockCountError("Say what to count again.");
  const c = await lockCount(tx, ctx, countId);
  expectStatus(c, "submitted");
  await tx.update(stockCount).set({ status: "counting", submittedBy: null, submittedAt: null }).where(and(eq(stockCount.id, c.id), eq(stockCount.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "stock_count", entityId: c.id, summary: `Sent stock count ${c.number} back: ${why}`, before: { status: c.status }, after: { status: "counting", reason: why } });
  return { number: c.number };
}

/** Give up on a count. Stock is untouched; the entries stay on record. */
export async function cancelStockCount(tx: Tx, ctx: CountActor, countId: string): Promise<{ number: string }> {
  const c = await lockCount(tx, ctx, countId);
  expectStatus(c, "counting", "submitted");
  await tx.update(stockCount).set({ status: "cancelled", closedBy: ctx.user.id, closedAt: sql`now()` }).where(and(eq(stockCount.id, c.id), eq(stockCount.garageId, ctx.garage.id)));
  await logActivity(tx, ctx, { action: "status_change", entityType: "stock_count", entityId: c.id, summary: `Cancelled stock count ${c.number}`, before: { status: c.status }, after: { status: "cancelled" } });
  return { number: c.number };
}

export type ApprovedCount = {
  number: string;
  /** Parts whose stock changed, up and down. */
  more: number;
  fewer: number;
  /** Job cards that now wait for a part they were holding. */
  shortCards: string[];
  /** Pending job card lines the found stock filled. */
  filled: number;
};

/**
 * Approve: every difference becomes one correction in the ledger, all or nothing. Job cards are
 * locked before stock rows, and stock rows in part id order, so this can't deadlock with a sale,
 * a receipt or work on a job card.
 */
export async function approveStockCount(tx: Tx, ctx: CountActor, countId: string): Promise<ApprovedCount> {
  const g = ctx.garage.id;
  const c = await lockCount(tx, ctx, countId);
  expectStatus(c, "submitted");
  if (c.kind === "opening") throw new StockCountError(`${c.number} is an opening count. It is applied when CarVolf turns on Track Inventory.`);
  if (!(await isStockTracked(tx, g))) throw new StockCountError("This garage doesn't count stock any more, so there is nothing to correct.");
  const lines = await tx
    .select({ partId: stockCountLine.partId, name: part.name, counted: stockCountLine.counted, onHand: stockCountLine.onHandWhenCounted })
    .from(stockCountLine)
    .innerJoin(part, and(eq(part.id, stockCountLine.partId), eq(part.garageId, g)))
    .where(and(eq(stockCountLine.countId, c.id), eq(stockCountLine.garageId, g)))
    .orderBy(asc(stockCountLine.partId));
  const changed = lines.map((l) => ({ ...l, diff: toMilli(l.counted) - toMilli(l.onHand) })).filter((l) => l.diff !== 0);
  const more = changed.filter((l) => l.diff > 0).map((l) => l.partId);
  const fewer = changed.filter((l) => l.diff < 0).map((l) => l.partId);

  const { waiting, sheets, holding } = await lockSheetsForCount(tx, g, c.branchId, { more, fewer });
  const shortened = new Map<string, string[]>();
  const moved: string[] = [];
  for (const l of changed) {
    const scope = { garageId: g, branchId: c.branchId, partId: l.partId, userId: ctx.user.id };
    const level = await lockStock(tx, scope);
    const after = toMilli(level.onHand) + l.diff;
    if (l.diff < 0 && after < 0) {
      moved.push(l.name);
      continue;
    }
    // Fewer left than job cards hold: the newest cards give theirs up first.
    let toRelease = l.diff < 0 ? Math.max(toMilli(level.reserved) - after, 0) : 0;
    const release = toRelease;
    for (const h of holding) {
      if (toRelease === 0) break;
      if (h.partId !== l.partId) continue;
      const take = Math.min(toMilli(h.reservedQuantity), toRelease);
      await tx.update(workOrderLine).set({ reservedQuantity: fromMilli(toMilli(h.reservedQuantity) - take), availability: "pending" }).where(eq(workOrderLine.id, h.id));
      shortened.set(h.workOrderId, [...(shortened.get(h.workOrderId) ?? []), l.name]);
      toRelease -= take;
    }
    // Held by a card opened since the cards were locked: nothing is saved, and a second try sees it.
    if (toRelease > 0) throw new StockCountError(`${l.name} was just reserved on another job card. Approve again.`);
    try {
      await applyCount(tx, scope, { difference: fromMilli(l.diff), release: fromMilli(release), countId: c.id, note: c.number });
    } catch (err) {
      if (err instanceof StockError) throw new StockCountError(err.message);
      throw err;
    }
  }
  if (moved.length) {
    const shown = moved.slice(0, 5).join(", ");
    throw new StockCountError(`More has left the store since these were counted than was on the shelf: ${shown}${moved.length > 5 ? ` and ${moved.length - 5} more` : ""}. Send the count back and count them again.`);
  }

  for (const [woId, names] of shortened) {
    await refreshWorkOrder(tx, g, woId);
    const s = sheets.get(woId)!;
    await addJobEvent(tx, ctx, s.jobId, "part_pending", `${[...new Set(names)].join(", ")} on ${s.number} waiting again: stock count ${c.number} found fewer`, { workOrderId: woId, stockCountId: c.id });
  }
  const filled = await fillWaitingSheets(tx, ctx, waiting, `stock count ${c.number}`);

  await tx.update(stockCount).set({ status: "approved", closedBy: ctx.user.id, closedAt: sql`now()` }).where(and(eq(stockCount.id, c.id), eq(stockCount.garageId, g)));
  const shortCards = [...shortened.keys()].map((id) => sheets.get(id)!.number).sort();
  const summary = changed.length ? `${changed.length} of ${lines.length} parts corrected (${more.length} up, ${fewer.length} down)` : `${lines.length} parts counted, all as recorded`;
  await logActivity(tx, ctx, {
    action: "approve",
    entityType: "stock_count",
    entityId: c.id,
    summary: `Approved stock count ${c.number}: ${summary}`,
    before: { status: c.status },
    after: { status: "approved", more: more.length, fewer: fewer.length, shortCards, filled },
  });
  if (changed.length) {
    await notify(tx, ctx, {
      event: "stock_updated",
      module: "inventory",
      branchId: c.branchId,
      severity: shortCards.length ? "warning" : "info",
      title: `Stock count ${c.number} approved`,
      body: `${summary}${shortCards.length ? `. Waiting for parts again: ${shortCards.join(", ")}` : ""}`,
      entityType: "stock_count",
      entityId: c.id,
    });
  }
  return { number: c.number, more: more.length, fewer: fewer.length, shortCards, filled };
}
