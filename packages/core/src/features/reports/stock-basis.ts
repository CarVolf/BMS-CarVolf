import { STOCK_COST_ENABLED } from "@bms-carvolf/config/inventory";

/** How stock is valued, in words, for the report, its print and export, Overview and stock counts. */
export const STOCK_BASIS = STOCK_COST_ENABLED
  ? { hint: "At average cost, before GST", column: "Average Cost", without: "Without a Cost", note: "On hand today at what it cost on average, before GST." }
  : { hint: "At purchase price", column: "Purchase Price", without: "Without Purchase Price", note: "On hand today × the part's purchase price." };
