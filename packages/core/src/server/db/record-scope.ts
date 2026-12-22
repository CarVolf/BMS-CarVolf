import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { RELEASED_PRODUCTS, type ProductKey } from "@bms-carvolf/config/products";

/**
 * Which records a change may touch: always one garage, and for a person also only the branches they
 * work at (`ctx.branches`, the same list that limits what they see; Garage Admins and staff without
 * branch assignments get every branch, see session.ts). A bare garage id, used by system jobs and by
 * services called from other services, means the whole garage.
 *
 * Record loaders (`lockJob`, `lockWorkOrder`, `lockInvoice`) take this instead of a garage id, so a
 * person limited to Branch A can't change a Branch B record by sending its id (finding F-05,
 * docs/security/security-audit-report.md).
 */
export type RecordScope = string | { garage: { id: string }; branches?: readonly { id: string; products?: readonly ProductKey[] }[] | null };

export function scopeOf(scope: RecordScope): { garageId: string; branchIds: string[] | null } {
  if (typeof scope === "string") return { garageId: scope, branchIds: null };
  return { garageId: scope.garage.id, branchIds: scope.branches ? scope.branches.map((b) => b.id) : null };
}

/** The branch condition for a record's `branchId` column; undefined when the scope is the whole garage. */
export function inBranches(column: PgColumn, branchIds: readonly string[] | null): SQL | undefined {
  if (branchIds === null) return undefined;
  return branchIds.length > 0 ? inArray(column, [...branchIds]) : sql`false`;
}

/**
 * Whether a job's product line is off at its own branch, so it can't be changed there. The guards
 * answer for the branch the person is switched to; a record may belong to another of their branches.
 * Never true for a system job, or where the branch's lines weren't loaded.
 */
export function lineOffAt(scope: RecordScope, branchId: string, productKey: string): boolean {
  const products: readonly string[] | undefined = linesAt(scope, branchId);
  return products !== undefined && !products.includes(productKey);
}

/** The lines a branch in the scope uses; undefined for a system job, or where they weren't loaded. */
export function linesAt(scope: RecordScope, branchId: string): readonly ProductKey[] | undefined {
  return typeof scope === "string" ? undefined : scope.branches?.find((b) => b.id === branchId)?.products;
}

/** Whether any branch in the scope leaves a line out: when none does, `lineOffAt` needs no lookup. */
export function someLineOff(scope: RecordScope): boolean {
  if (typeof scope === "string") return false;
  return Boolean(scope.branches?.some((b) => b.products && RELEASED_PRODUCTS.some((k) => !b.products!.includes(k))));
}

export const LINE_OFF_AT_BRANCH = "This branch doesn't use the job's product line. A Garage Admin can change that in Branches.";
