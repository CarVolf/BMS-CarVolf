import { JOB_PRODUCT_LABELS, jobProducts, type JobProductKey } from "@bms-carvolf/config/products";

/**
 * The product line to store on a new job, or what is wrong. `branchProducts`: the lines the job's
 * own branch uses. One job has one line; a visit that needs two kinds of work is two jobs. Nothing
 * chosen means the branch's first job line: the only one at most branches, and all an older phone
 * app, which doesn't send a line, can expect. Pure; the database checks the line again on write.
 */
export function newJobProduct(branchProducts: readonly string[], chosen?: JobProductKey): { line: JobProductKey } | { error: string } {
  const open = jobProducts(branchProducts);
  if (open.length === 0) return { error: "This branch doesn't take job cards. Choose another branch." };
  if (chosen && !open.includes(chosen)) return { error: `This branch doesn't take ${JOB_PRODUCT_LABELS[chosen]} jobs. Choose another product line.` };
  return { line: chosen ?? open[0]! };
}
