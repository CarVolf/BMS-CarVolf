import "server-only";
import { eq } from "drizzle-orm";
import { part } from "@bms-carvolf/database/schema";
import type { Tx } from "../../server/db/types";
import { applyOpeningCounts, lockForOpening, type AppliedOpening } from "../inventory/stock-counts/opening";
import { resyncOpenJobCards } from "../job-sheets/stock-mode";
import { lockParts } from "../../server/inventory/stock";
import { getInventorySettings, SETTING_KEYS, writeSetting } from "./settings-store";

/**
 * Switch one garage's stock quantity tracking inside the caller's transaction. Only a CarVolf
 * Super Admin changes it, from the console's Garage Features → Inventory. Open job cards are re-synced
 * in the new mode's terms (features/job-sheets/stock-mode.ts). Turning it on first sets stock from the
 * garage's submitted opening counts, so job cards reserve what is really on the shelf; a count still
 * being entered refuses the switch (StockCountError). The caller writes the activity log
 * entry; nothing is written when the garage is already in that mode.
 */
export async function applyStockTracking(
  tx: Tx,
  actor: { garageId: string; userId: string },
  trackQuantity: boolean,
): Promise<{ changed: boolean; cards: number; opening: AppliedOpening[]; before: { trackQuantity: boolean } }> {
  const before = await getInventorySettings(actor.garageId, tx);
  if (before.trackQuantity === trackQuantity) return { changed: false, cards: 0, opening: [], before };
  // Every part at once: counts and job cards take them branch by branch below.
  const parts = await tx.select({ id: part.id }).from(part).where(eq(part.garageId, actor.garageId));
  await lockParts(tx, actor.garageId, parts.map((p) => p.id));
  if (trackQuantity) await lockForOpening(tx, actor.garageId);
  const off = !trackQuantity ? await resyncOpenJobCards(tx, actor, false) : 0;
  await writeSetting(tx, actor.garageId, SETTING_KEYS.inventory, { trackQuantity }, actor.userId);
  const opening = trackQuantity ? await applyOpeningCounts(tx, actor) : [];
  const on = trackQuantity ? await resyncOpenJobCards(tx, actor, true) : 0;
  return { changed: true, cards: off + on, opening, before };
}

/** For the activity log: "; stock at Main set from SC-0001 (240 parts); re-checked parts on 2 open job cards". */
export function stockTrackingDetail(r: { cards: number; opening: AppliedOpening[] }): string {
  const opening = r.opening.map((o) => `; stock at ${o.branchName} set from ${o.number} (${o.parts} ${o.parts === 1 ? "part" : "parts"})`).join("");
  return `${opening}${r.cards ? `; re-checked parts on ${r.cards} open job card${r.cards === 1 ? "" : "s"}` : ""}`;
}
