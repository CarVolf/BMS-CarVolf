/**
 * Primary tabs for Inventory, for `PageTabs`. Purchase Orders has its own. Stock Counts shows whether
 * or not the garage counts stock: before that, it is where the opening count is prepared.
 */
export const INVENTORY_TABS = [
  { href: "/inventory/parts", label: "Parts Catalogue" },
  { href: "/inventory/suppliers", label: "Suppliers" },
  { href: "/inventory/counts", label: "Stock Counts" },
];

/** Primary tabs for Purchase Orders (its own sidebar item): the reorder list, orders, Part In for everything received into stock, and goods returned to suppliers. */
export const PURCHASE_TABS = [
  { href: "/inventory/purchase-orders", label: "Purchase Orders" },
  { href: "/inventory/reorder", label: "Reorder List" },
  { href: "/inventory/part-in", label: "Part In" },
  { href: "/inventory/returns", label: "Returns" },
];
