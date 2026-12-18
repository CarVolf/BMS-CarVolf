import "server-only";
import type { Tx } from "../../server/db/types";
import { resyncOpenJobCards } from "../job-sheets/stock-mode";
import { getInventorySettings, SETTING_KEYS, writeSetting } from "./settings-store";

/**
 * Switch one garage's stock quantity tracking inside the caller's transaction: the garage's own
 * the Parts Catalogue's Track Inventory switch and CarVolf's Garage Features both come here. Open job cards are re-synced
 * in the new mode's terms (features/job-sheets/stock-mode.ts). The caller writes the activity log
 * entry; nothing is written when the garage is already in that mode.
 */
export async function applyStockTracking(
  tx: Tx,
  actor: { garageId: string; userId: string },
  trackQuantity: boolean,
): Promise<{ changed: boolean; cards: number; before: { trackQuantity: boolean } }> {
  const before = await getInventorySettings(actor.garageId, tx);
  if (before.trackQuantity === trackQuantity) return { changed: false, cards: 0, before };
  const off = !trackQuantity ? await resyncOpenJobCards(tx, actor, false) : 0;
  await writeSetting(tx, actor.garageId, SETTING_KEYS.inventory, { trackQuantity }, actor.userId);
  const on = trackQuantity ? await resyncOpenJobCards(tx, actor, true) : 0;
  return { changed: true, cards: off + on, before };
}

/** "Turned on stock quantity tracking; re-checked parts on 2 open job cards". */
export function stockTrackingSummary(trackQuantity: boolean, cards: number): string {
  return `${trackQuantity ? "Turned on" : "Turned off"} stock quantity tracking${cards ? `; re-checked parts on ${cards} open job card${cards === 1 ? "" : "s"}` : ""}`;
}
