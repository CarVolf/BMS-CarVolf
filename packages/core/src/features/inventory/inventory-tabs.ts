/**
 * Primary tabs for Inventory, for `PageTabs`. Purchase Orders has its own. Stock Counts only where
 * the garage counts stock (Track Inventory).
 */
export const inventoryTabs = (trackQuantity: boolean) => [
  { href: "/inventory/parts", label: "Parts Catalogue" },
  { href: "/inventory/suppliers", label: "Suppliers" },
  ...(trackQuantity ? [{ href: "/inventory/counts", label: "Stock Counts" }] : []),
];

/** Primary tabs for Purchase Orders (its own sidebar item): orders, and Part In for everything received into stock. */
export const PURCHASE_TABS = [
  { href: "/inventory/purchase-orders", label: "Purchase Orders" },
  { href: "/inventory/part-in", label: "Part In" },
];
