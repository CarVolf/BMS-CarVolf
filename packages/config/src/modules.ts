/**
 * The single list of garage-app modules. Navigation, plan gating, garage feature
 * overrides and the role permission matrix all read this. Keys are stored in the
 * database (plan_module, garage_module_override, role.permissions); never rename one.
 * No UI imports here, so scripts and the server can use it; icons live in module-icons.tsx.
 */

export const RIGHTS = ["view", "create", "edit", "delete", "export", "settings"] as const;
export type Right = (typeof RIGHTS)[number];

/** Sidebar groups, in order. The sidebar's entries within each live in navigation.ts. */
export const MODULE_GROUPS = [
  { key: "operation", label: "Operations" },
  { key: "service", label: "Service Operations" },
  { key: "finance", label: "Finance" },
  { key: "inventory", label: "Inventory & Records" },
  { key: "customers", label: "Customer" },
  { key: "garage", label: "Garage" },
] as const;
export type ModuleGroup = (typeof MODULE_GROUPS)[number]["key"];

export type ModuleDef = {
  key: string;
  label: string;
  group: ModuleGroup;
  href: string;
  /** Release that builds the screen. Later-release modules stay hidden from navigation. */
  release: 1 | 2 | 3;
  /** Always available regardless of plan or overrides (core administration). */
  alwaysOn?: boolean;
  /**
   * A switch on part of a screen, not a screen of its own: off unless the plan or a Super
   * Admin (Garage Features) turns it on; never in navigation or role permissions.
   */
  feature?: boolean;
  /**
   * A screen on trial: a plan that lists it doesn't switch it on, only CarVolf turning it on for a
   * garage (Garage Features) does. Lets a pilot start without every garage on the plan getting it.
   */
  optIn?: boolean;
  /** For a feature switch: the screen it sits on, so Garage Features lists it under that page. */
  parent?: string;
};

export const MODULES = [
  { key: "dashboard", label: "Overview", group: "operation", href: "/overview", release: 1, alwaysOn: true },
  { key: "notifications", label: "Notifications", group: "operation", href: "/notifications", release: 2 },

  { key: "check_in", label: "Check-In", group: "service", href: "/check-in", release: 1 },
  { key: "inspections", label: "Inspections", group: "service", href: "/inspections", release: 1 },
  { key: "estimates", label: "Estimates", group: "service", href: "/estimates", release: 1 },
  { key: "job_sheets", label: "Job Cards", group: "service", href: "/job-sheets", release: 1 },
  { key: "qc", label: "Quality Control", group: "service", href: "/qc", release: 1 },
  { key: "delivery", label: "Ready to Deliver", group: "service", href: "/delivery", release: 1 },
  { key: "rwr", label: "RWR", group: "service", href: "/rwr", release: 1 },
  { key: "completed", label: "Completed Jobs", group: "service", href: "/completed", release: 1 },
  // The garage's own services (Settings → Services) and adding them to Job Cards: off until a Super Admin turns it on (Garage Features).
  { key: "job_services", label: "Services", group: "service", href: "/job-sheets", release: 1, feature: true, parent: "job_sheets" },
  { key: "pick_drop", label: "Pick & Drop", group: "service", href: "/pick-drop", release: 2 },
  { key: "appointments", label: "Appointments", group: "service", href: "/appointments", release: 1, optIn: true },
  { key: "workshop", label: "Workshop Monitor", group: "service", href: "/workshop", release: 3 },

  { key: "vehicles", label: "Vehicles", group: "operation", href: "/vehicles", release: 1 },
  { key: "customers", label: "Customers", group: "operation", href: "/customers", release: 1 },
  { key: "leads", label: "Leads", group: "customers", href: "/leads", release: 2 },

  { key: "invoices", label: "Invoices", group: "finance", href: "/invoices", release: 1 },
  { key: "payments", label: "Payments", group: "finance", href: "/payments", release: 1 },

  { key: "inventory", label: "Inventory", group: "inventory", href: "/inventory/parts", release: 1 },
  { key: "reports", label: "Reports", group: "inventory", href: "/reports", release: 1 },
  { key: "documents", label: "Documents", group: "garage", href: "/documents", release: 2 },

  { key: "campaigns", label: "Campaigns & Reminders", group: "customers", href: "/campaigns", release: 2 },
  { key: "feedback", label: "Feedback", group: "customers", href: "/feedback", release: 2 },
  { key: "membership", label: "Membership", group: "customers", href: "/membership", release: 2 },
  { key: "ai", label: "AI & Automation", group: "garage", href: "/ai", release: 3 },

  { key: "garage_profile", label: "Garage Profile", group: "garage", href: "/garage", release: 1, alwaysOn: true },
  { key: "staff", label: "Staff", group: "garage", href: "/staff", release: 1 },
  // Not in any plan by default: CarVolf picks the plans that get it (console → Plans).
  { key: "attendance", label: "Attendance", group: "garage", href: "/attendance", release: 1 },
  { key: "branches", label: "Branches", group: "garage", href: "/branches", release: 1 },
  { key: "settings", label: "Settings", group: "garage", href: "/settings", release: 1, alwaysOn: true },
  { key: "subscription", label: "Plan Details", group: "garage", href: "/subscription", release: 1, alwaysOn: true },
  { key: "audit", label: "Activity Logs", group: "garage", href: "/activity", release: 2 },
] as const satisfies readonly ModuleDef[];

export type ModuleKey = (typeof MODULES)[number]["key"];

export const MODULE_KEYS = MODULES.map((m) => m.key) as ModuleKey[];
export const ALWAYS_ON: ModuleKey[] = MODULES.filter((m) => "alwaysOn" in m && m.alwaysOn).map((m) => m.key);
/** Built in this release; used to hide unbuilt modules from navigation. */
export const CURRENT_RELEASE = 1;
/** Feature switches (see ModuleDef.feature). Only a Super Admin changes them in Garage Features. */
export const FEATURE_KEYS: ModuleKey[] = MODULES.filter((m) => "feature" in m && m.feature).map((m) => m.key);
/** Screens on trial (see ModuleDef.optIn). */
export const OPT_IN_KEYS: ModuleKey[] = MODULES.filter((m) => "optIn" in m && m.optIn).map((m) => m.key);
/** Whether a plan listing this module switches it on. */
export const followsPlan = (key: string): boolean => !(OPT_IN_KEYS as string[]).includes(key);
/** Screens people open: every module except feature switches. */
export const SCREEN_MODULES = MODULES.filter((m) => !("feature" in m && m.feature));

/**
 * Where people land after sign-in: the first of these their role can open. Technicians
 * land on Job Cards, accountants on Invoices, without anyone configuring it.
 */
export const LANDING_ORDER: ModuleKey[] = [
  "dashboard", "job_sheets", "check_in", "qc", "inspections", "delivery", "invoices", "payments",
  "inventory", "customers", "vehicles", "estimates", "completed", "rwr", "staff", "settings",
];

export function isModuleKey(value: string): value is ModuleKey {
  return (MODULE_KEYS as string[]).includes(value);
}

export function moduleDef(key: ModuleKey): ModuleDef {
  return MODULES.find((m) => m.key === key)!;
}

/**
 * Default modules per plan (product doc §07). The seed writes these to plan_module;
 * after that the platform console owns them.
 * Check-In, inspections, delivery, RWR and completed jobs are part of the core loop,
 * so every plan has them. Without QC, Work Complete goes straight to Completed.
 */
const CORE: ModuleKey[] = [
  "dashboard", "check_in", "inspections", "estimates", "job_sheets", "delivery", "rwr", "completed",
  "vehicles", "customers", "invoices", "payments", "garage_profile", "staff", "branches", "settings", "subscription",
];
export const PLAN_MODULE_DEFAULTS: Record<string, ModuleKey[]> = {
  free: CORE,
  professional: [...CORE, "inventory", "qc", "pick_drop", "appointments", "leads", "workshop", "ai", "notifications", "reports", "documents", "campaigns", "feedback", "membership"],
  business: [...CORE, "inventory", "qc", "pick_drop", "appointments", "leads", "workshop", "ai", "notifications", "reports", "documents", "campaigns", "feedback", "membership", "audit"],
  // Feature switches start off on every plan; a Super Admin turns them on per garage.
  enterprise: MODULE_KEYS.filter((k) => !FEATURE_KEYS.includes(k)),
};

// Console (platform) areas for CarVolf Admins.
export const PLATFORM_AREAS = [
  { key: "garages", label: "Garages", href: "/admin/garages" },
  { key: "approvals", label: "Pending Approvals", href: "/admin/approvals" },
  { key: "plans", label: "Plans", href: "/admin/plans" },
  { key: "features", label: "Garage Features", href: "/admin/features" },
  { key: "vehicle_master", label: "Vehicle Master", href: "/admin/master/vehicles" },
  // The key is stored on admins; it opened Service Master too until garages took over their services.
  { key: "service_master", label: "Facility Master", href: "/admin/master/facilities" },
  { key: "locations", label: "Locations", href: "/admin/master/locations" },
  { key: "parts_master", label: "Parts Master", href: "/admin/master/parts" },
  { key: "admins", label: "Admin Users", href: "/admin/users" },
  { key: "branding", label: "Branding", href: "/admin/settings/branding" },
] as const;
export type PlatformArea = (typeof PLATFORM_AREAS)[number]["key"];
