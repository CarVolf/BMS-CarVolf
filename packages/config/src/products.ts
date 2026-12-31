import type { ModuleKey } from "./modules";

/** Only shipped products may be assigned. Later products need their own data/access migration. */
export const PRODUCT_KEYS = ["garage", "inventory"] as const;
export type ProductKey = (typeof PRODUCT_KEYS)[number];
export const PRODUCTS = [
  { key: "garage", label: "Garage", description: "Job cards from check-in to delivery, estimates and quality control." },
  { key: "inventory", label: "Inventory Management", description: "Parts, stock, suppliers and purchase orders." },
] as const;
export const DEFAULT_PRODUCTS: readonly ProductKey[] = PRODUCT_KEYS;

/**
 * Lines whose work is done on job cards: what job.product_key can hold, first one the default.
 * The database accepts Detailing Studio before it is released, so the API can follow the migration;
 * no business has a detailing job until the line joins PRODUCT_KEYS and can be assigned. A new
 * line here also needs the job, garage_product and branch_product checks widened in a migration.
 */
export const JOB_PRODUCT_KEYS = ["garage", "detailing"] as const;
export type JobProductKey = (typeof JOB_PRODUCT_KEYS)[number];
export const JOB_PRODUCT_LABELS: Record<JobProductKey, string> = { garage: "Garage", detailing: "Detailing Studio" };

/** Of these lines, the ones a job can be for, in order. */
export function jobProducts(products: readonly string[]): JobProductKey[] {
  return JOB_PRODUCT_KEYS.filter((k) => products.includes(k));
}

/** Explicit and exhaustive: a new module must deliberately choose its owners or be shared. */
export const MODULE_PRODUCTS = {
  dashboard: [], notifications: [], check_in: ["garage"], inspections: ["garage"],
  estimates: ["garage"], job_sheets: ["garage"], qc: ["garage"], delivery: ["garage"],
  rwr: ["garage"], completed: ["garage"], job_services: ["garage"], pick_drop: ["garage"],
  appointments: [], workshop: ["garage"], vehicles: [], customers: [], leads: [],
  invoices: [], payments: [], inventory: ["inventory"], reports: [], documents: [],
  campaigns: [], feedback: [], membership: [], ai: [], garage_profile: [], staff: [],
  attendance: [], branches: [], settings: [], subscription: [], audit: [],
} satisfies Record<ModuleKey, readonly ProductKey[]>;

export function isProductKey(value: string): value is ProductKey {
  return (PRODUCT_KEYS as readonly string[]).includes(value);
}
export function moduleInProducts(module: ModuleKey, products: readonly string[]): boolean {
  const owners: readonly ProductKey[] = MODULE_PRODUCTS[module];
  return owners.length === 0 || owners.some((p) => products.includes(p));
}
/**
 * Of these lines, the ones a plan has no module for. A line never adds modules, so turning one on
 * under such a plan opens nothing until the plan changes or Garage Features adds the module.
 */
export function productsMissingFromPlan(products: readonly ProductKey[], planModules: readonly string[]): ProductKey[] {
  return PRODUCT_KEYS.filter((p) => products.includes(p) && !planModules.some((m) => m in MODULE_PRODUCTS && (MODULE_PRODUCTS[m as ModuleKey] as readonly ProductKey[]).includes(p)));
}
/** null means inherit. An explicit empty selection means no product-specific modules. */
export function effectiveProducts(business: readonly string[], branch: readonly string[] | null): ProductKey[] {
  return PRODUCT_KEYS.filter((p) => business.includes(p) && (branch === null || branch.includes(p)));
}
