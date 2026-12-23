import "server-only";
import type { GarageContext } from "../../server/auth/session";
import { INVENTORY_TABS } from "./inventory-tabs";
import { transfersOn } from "./transfers/queries";

/** Inventory's tabs for this garage: Transfers only where stock is counted at two or more branches. */
export async function inventoryTabsFor(ctx: GarageContext) {
  return (await transfersOn(ctx)) ? [...INVENTORY_TABS, { href: "/inventory/transfers", label: "Transfers" }] : INVENTORY_TABS;
}
