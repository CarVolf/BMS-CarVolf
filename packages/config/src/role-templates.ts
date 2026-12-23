import { MODULE_KEYS, RIGHTS, type ModuleKey, type Right } from "./modules";
import type { ProductKey } from "./products";

/**
 * Default garage roles (product doc §02, decision D5). Copied into each garage at
 * onboarding (role.is_system = true); garages can then edit, duplicate or add roles.
 */
export type Permissions = Partial<Record<ModuleKey, Right[]>>;

const ALL: Right[] = [...RIGHTS];
const VIEW: Right[] = ["view"];
const VCE: Right[] = ["view", "create", "edit"];
const VCEX: Right[] = ["view", "create", "edit", "export"];

function grant(modules: ModuleKey[], rights: Right[]): Permissions {
  return Object.fromEntries(modules.map((m) => [m, rights]));
}

export type RoleTemplate = { key: string; name: string; description: string; permissions: Permissions };

/** Rights for the two technician roles: their own job cards and inspections, read-only parts. */
const TECHNICIAN: Permissions = {
  job_sheets: ["view", "edit"],
  inspections: ["view", "edit"],
  ...grant(["vehicles", "inventory"], VIEW),
};

/*
 * Since 16 Dec 2026 the defaults are these six, in this order. Garages onboarded earlier also keep
 * their older system roles (Service Advisor, QC Inspector, Receptionist, Store Keeper, Accountant);
 * migration 0045 added the new ones to them and renamed Garage Manager to General Manager, and
 * 0046 made the old ones ordinary (deletable once empty) roles.
 */
export const ROLE_TEMPLATES: RoleTemplate[] = [
  {
    key: "garage_admin",
    name: "Garage Admin",
    description: "Full access to the garage. Every garage keeps at least one.",
    permissions: grant(MODULE_KEYS, ALL),
  },
  {
    key: "manager",
    name: "General Manager",
    description: "Runs daily operations, including QC; views branches and settings.",
    permissions: {
      ...grant(
        ["dashboard", "check_in", "inspections", "estimates", "job_sheets", "qc", "delivery", "rwr", "completed",
         "vehicles", "customers", "invoices", "payments", "inventory", "staff", "attendance", "reports", "documents",
         "pick_drop", "appointments", "leads", "workshop", "notifications"],
        VCEX,
      ),
      ...grant(["branches", "settings", "garage_profile", "subscription"], VIEW),
    },
  },
  {
    key: "technician",
    name: "Technician",
    description: "Mechanical work on assigned job cards: updates progress and parts, marks work complete.",
    permissions: TECHNICIAN,
  },
  {
    key: "bodyshop_technician",
    name: "Bodyshop Technician",
    description: "Denting, painting and body repair on assigned job cards.",
    permissions: TECHNICIAN,
  },
  {
    key: "inventory_manager",
    name: "Inventory Manager",
    description: "Parts catalogue, stock, purchase orders, suppliers and their bills.",
    permissions: {
      ...grant(["inventory", "supplier_bills"], [...VCEX, "delete"]),
      job_sheets: VIEW,
      reports: VIEW,
    },
  },
  {
    key: "cco",
    name: "CCO",
    description: "Customer care: check-in, job cards, estimates, customers, delivery, invoices and payments.",
    permissions: {
      ...grant(["check_in", "inspections", "estimates", "rwr", "vehicles", "customers", "appointments", "pick_drop", "leads", "delivery"], VCE),
      // Create Job Card opens the visit and its sheet; technicians do the work (edit).
      job_sheets: ["view", "create"],
      ...grant(["invoices", "payments"], VCEX),
      ...grant(["dashboard", "completed", "inventory", "reports"], VIEW),
    },
  },
];

/**
 * Default roles that make sense only with one product line. A business gets them when CarVolf
 * switches the line on (or starts it with the line), so nobody sees a role for work they don't do.
 */
export const LINE_ROLE_TEMPLATES: (RoleTemplate & { line: ProductKey })[] = [
  {
    key: "insurance_coordinator",
    line: "body_shop",
    name: "Insurance Coordinator",
    description: "Insurance claims from intimation to the insurer's decision, with their estimates and invoices.",
    permissions: { claims: VCE, estimates: ["view", "edit"], invoices: VIEW },
  },
];

/** The roles a business with these lines starts with. */
export function roleTemplatesFor(lines: readonly ProductKey[]): RoleTemplate[] {
  return [...ROLE_TEMPLATES, ...LINE_ROLE_TEMPLATES.filter((t) => lines.includes(t.line))];
}

const ALL_TEMPLATES: readonly RoleTemplate[] = [...ROLE_TEMPLATES, ...LINE_ROLE_TEMPLATES];

export function roleTemplate(key: string): RoleTemplate | undefined {
  return ALL_TEMPLATES.find((t) => t.key === key);
}

/**
 * Order for role lists: system roles in template order (Garage Admin first), then the garage's
 * own roles by name.
 */
export function byRoleOrder(a: { key: string; name: string; isSystem: boolean }, b: { key: string; name: string; isSystem: boolean }): number {
  const rank = (r: { key: string; isSystem: boolean }) => {
    const i = r.isSystem ? ALL_TEMPLATES.findIndex((t) => t.key === r.key) : -1;
    return i === -1 ? ALL_TEMPLATES.length + (r.isSystem ? 0 : 1) : i;
  };
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}
