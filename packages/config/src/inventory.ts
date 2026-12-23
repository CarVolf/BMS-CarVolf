/**
 * Whether stock carries its own cost: a weighted average per part and branch, before GST. While it is
 * false, stock is valued at each part's purchase price, no cost is written, and any cost a level
 * holds is cleared when it moves.
 *
 * Stays false until CarVolf-API moves stock with the same rules: a phone moving stock without its
 * cost would leave a wrong value that looks right (docs/architecture/inventory-plan.md, section 11).
 */
export const STOCK_COST_ENABLED: boolean = false;

/**
 * Whether parts can keep batches (number and expiry), for those with `part.track_batches` on. While it
 * is false no part can be switched to batches and stock moves as if none were.
 *
 * Stays false until CarVolf-API picks batches with the same rules: a phone fitting a part would
 * otherwise take it from no batch at all (same plan, sections 9 and 11).
 */
export const BATCHES_ENABLED: boolean = false;
