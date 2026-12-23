import type { ModuleKey } from "./modules";

/**
 * Product lines: named sets of modules that CarVolf switches on per business. A layer above
 * modules.ts, not a replacement: plans, Garage Features, workflow switches and role rights still
 * apply on top, and a line never grants a module the plan lacks. Keys are stored in the database
 * (garage_product, branch_product, job.product_key); never rename one.
 * Plan and rules: docs/architecture/product-lines-plan.md. No UI imports here.
 */

export type ProductDef = {
  key: string;
  label: string;
  /**
   * Built and open to businesses. Until then the line is ignored even where a row exists. Each
   * line has its own flag, apart from CURRENT_RELEASE, because lines can ship in any order.
   */
  released: boolean;
  /** Modules this line brings. Several lines can own one; it is on when any of them is. */
  modules: readonly ModuleKey[];
};

/** Every product line, in display order. An unreleased line lists only modules that exist today. */
export const PRODUCTS = [
  {
    key: "garage",
    label: "Garage",
    released: true,
    modules: [
      "check_in", "inspections", "estimates", "job_sheets", "job_services", "qc", "delivery", "rwr", "completed",
      "pick_drop", "workshop",
    ],
  },
  { key: "inventory", label: "Inventory Management", released: true, modules: ["inventory", "supplier_bills"] },
  {
    key: "body_shop",
    label: "Body Shop",
    released: false,
    modules: ["check_in", "inspections", "claims", "estimates", "job_sheets", "qc", "delivery", "rwr", "completed"],
  },
  {
    key: "detailing",
    label: "Detailing Studio",
    released: false,
    modules: ["check_in", "inspections", "job_sheets", "qc", "delivery", "completed"],
  },
  { key: "used_cars", label: "Used Car Dealers", released: false, modules: ["inspections"] },
] as const satisfies readonly ProductDef[];

export type ProductKey = (typeof PRODUCTS)[number]["key"];

/**
 * Modules no line owns: every business has them, whichever lines are on. Written out rather than
 * worked out, so a new module fails the test until someone decides whether it is shared or owned.
 */
export const SHARED_MODULES: readonly ModuleKey[] = [
  "dashboard", "notifications", "vehicles", "customers", "leads", "appointments", "invoices", "payments",
  "reports", "documents", "campaigns", "feedback", "membership", "ai", "garage_profile", "staff",
  "attendance", "branches", "settings", "subscription", "audit",
];

/** Lines a business has when none are stored: what every business had before product lines. */
export const DEFAULT_PRODUCTS: readonly ProductKey[] = ["garage", "inventory"];

/**
 * Whether a business may lose a line: by switching it off, or by being created without a default
 * one. Stays false until CarVolf-API applies product lines too; until then a phone would keep full
 * access to a line the web hides (docs/architecture/product-lines-plan.md, section 5).
 */
export const PRODUCT_LINES_REMOVABLE: boolean = false;

/**
 * Whether a business can narrow a branch to some of its lines. Stays false until CarVolf-API
 * applies branch lines too (same plan, section 5); stored rows are honoured either way.
 */
export const BRANCH_LINES_ENABLED: boolean = false;

/** Lines CarVolf can switch on today. */
export const RELEASED_PRODUCTS: readonly ProductKey[] = PRODUCTS.filter((p) => p.released).map((p) => p.key);

export function isProductKey(value: string): value is ProductKey {
  return PRODUCTS.some((p) => p.key === value);
}

export function productDef(key: ProductKey): ProductDef {
  return PRODUCTS.find((p) => p.key === key)!;
}

/**
 * The lines a business has, from its stored keys, in display order. None stored means the
 * defaults, so a business created before its rows existed keeps its screens. Unknown and
 * unreleased keys grant nothing. A write must store the defaults first when there are no rows;
 * otherwise adding one line would drop them.
 */
export function productLines(stored: readonly string[]): ProductKey[] {
  const keys: readonly string[] = stored.length === 0 ? DEFAULT_PRODUCTS : stored;
  return PRODUCTS.filter((p) => p.released && keys.includes(p.key)).map((p) => p.key);
}

/**
 * The lines one branch uses: every line the business has, or the ones it was narrowed to. A
 * narrowed branch whose lines are all off for the business has none left: shared modules only,
 * never all of them again.
 */
export function branchLines(garageLines: readonly ProductKey[], stored: readonly string[]): ProductKey[] {
  return stored.length === 0 ? [...garageLines] : garageLines.filter((k) => stored.includes(k));
}

/** The lines, of these, whose work is done on job cards: the ones a new job can be for. */
export function jobLines(lines: readonly ProductKey[]): ProductKey[] {
  const owners = ownersOf("job_sheets");
  return lines.filter((k) => owners.includes(k));
}

/** Whether a business with these lines (from `productLines`) can have this module at all. */
export function moduleInLines(module: ModuleKey, lines: readonly ProductKey[]): boolean {
  return SHARED_MODULES.includes(module) || ownersOf(module).some((p) => lines.includes(p));
}

/**
 * Whether any business can have this module yet: it is shared, or a released line brings it. Screens
 * that list modules (role editor, plans, Garage Features) leave the others out, so nobody sees a
 * module of a line that isn't open. Stored rights and plan rows for it stay as they are.
 */
export function moduleReleased(module: ModuleKey): boolean {
  return moduleInLines(module, PRODUCTS.filter((p) => p.released).map((p) => p.key));
}

/** Lines that bring this module, released or not. Empty for a shared module. */
export function ownersOf(module: ModuleKey): ProductKey[] {
  return PRODUCTS.filter((p) => (p.modules as readonly ModuleKey[]).includes(module)).map((p) => p.key);
}
