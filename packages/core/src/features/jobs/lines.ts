import { jobLines, productDef, type ProductKey } from "@bms-carvolf/config/products";
import type { GarageContext } from "../../server/auth/session";

/*
 * Which product line a job is for. Pure, so the forms, the list and the service agree. One job has
 * one line; a visit that needs two kinds of work is two jobs.
 */

/** Lines a new job at the current branch can be for. The picker, the filter and the column show only when there is a choice. */
export function branchJobLines(ctx: Pick<GarageContext, "branch" | "branches" | "products">): ProductKey[] {
  return jobLines(ctx.branches.find((b) => b.id === ctx.branch.id)?.products ?? ctx.products);
}

/**
 * The line to store on a new job, or what is wrong. `lines` is what the branch uses (undefined for
 * system jobs, which aren't limited). Nothing chosen means the first: the only one for most
 * branches, and what an older app build, which doesn't send it, can expect.
 */
export function newJobLine(lines: readonly ProductKey[] | undefined, chosen: ProductKey | undefined): { line: ProductKey } | { error: string } {
  if (!lines) return { line: chosen ?? "garage" };
  const open = jobLines(lines);
  if (open.length === 0) return { error: "This branch doesn't take jobs. Choose another branch." };
  if (chosen && !open.includes(chosen)) return { error: `This branch doesn't take ${productDef(chosen).label} jobs. Choose another product line.` };
  return { line: chosen ?? open[0]! };
}
