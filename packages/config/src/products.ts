import type { ModuleKey } from "./modules";

/** Every product line the app knows, in display order. Keys are stored in the database; never rename one. */
export const PRODUCT_KEYS = ["garage", "inventory", "detailing"] as const;
export type ProductKey = (typeof PRODUCT_KEYS)[number];
export const PRODUCTS = [
  { key: "garage", label: "Garage", description: "Job cards from check-in to delivery, estimates and quality control." },
  { key: "inventory", label: "Inventory Management", description: "Parts, stock, suppliers and purchase orders." },
  { key: "detailing", label: "Detailing Studio", description: "Wash, polish, coating and film jobs, priced by car size, with before and after photos." },
] as const satisfies readonly { key: ProductKey; label: string; description: string }[];

/**
 * Lines CarVolf can give a business. Detailing Studio is built but held back until CarVolf-API
 * writes each job's line: today it writes every job as Garage, which a business with only Detailing
 * Studio has refused (docs/architecture/product-lines.md → Releasing Detailing Studio). A line a
 * business already has keeps working either way. To release it, add it here.
 */
export const ASSIGNABLE_PRODUCT_KEYS = ["garage", "inventory"] as const satisfies readonly ProductKey[];
export type AssignableProductKey = (typeof ASSIGNABLE_PRODUCT_KEYS)[number];
export const isAssignable = (key: ProductKey): key is AssignableProductKey => (ASSIGNABLE_PRODUCT_KEYS as readonly ProductKey[]).includes(key);

/** Those lines with their labels, for pickers. */
export const ASSIGNABLE_PRODUCTS = ASSIGNABLE_PRODUCT_KEYS.map((key) => ({ ...PRODUCTS.find((p) => p.key === key)!, key }));

/** What a new business gets unless a Super Admin chooses. */
export const DEFAULT_PRODUCTS: readonly AssignableProductKey[] = ["garage", "inventory"];

export const productLabel = (key: ProductKey): string => PRODUCTS.find((p) => p.key === key)!.label;

/**
 * Lines whose work is done on job cards: what job.product_key can hold, first one the default. A
 * new one also needs the job, garage_product and branch_product checks widened in a migration.
 */
export const JOB_PRODUCT_KEYS = ["garage", "detailing"] as const satisfies readonly ProductKey[];
export type JobProductKey = (typeof JOB_PRODUCT_KEYS)[number];

/** Of these lines, the ones a job can be for, in order. */
export function jobProducts(products: readonly string[]): JobProductKey[] {
  return JOB_PRODUCT_KEYS.filter((k) => products.includes(k));
}

/** Explicit and exhaustive: a new module must deliberately choose its owners or be shared. */
export const MODULE_PRODUCTS = {
  dashboard: [], notifications: [], check_in: ["garage", "detailing"], inspections: ["garage", "detailing"],
  estimates: ["garage", "detailing"], job_sheets: ["garage", "detailing"], qc: ["garage", "detailing"], delivery: ["garage", "detailing"],
  rwr: ["garage", "detailing"], completed: ["garage", "detailing"], job_services: ["garage", "detailing"], pick_drop: ["garage", "detailing"],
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
