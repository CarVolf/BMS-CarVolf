/**
 * Whether stock carries its own cost: a weighted average per part and branch, before GST. While it is
 * false, stock is valued at each part's purchase price, no cost is written, and any cost a level
 * holds is cleared when it moves.
 *
 * Stays false until CarVolf-API moves stock with the same rules: a phone moving stock without its
 * cost would leave a wrong value that looks right (docs/architecture/inventory-plan.md, section 11).
 */
export const STOCK_COST_ENABLED: boolean = false;
