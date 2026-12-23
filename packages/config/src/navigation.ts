import { MODULE_GROUPS, type ModuleDef, type ModuleGroup, type ModuleKey } from "./modules";

/*
 * The garage sidebar. One entry can stand for several modules (Job Card covers every
 * stage from Check-In to Completed); those pages share section tabs, see `sectionTabs`.
 * Access stays per module: an entry shows when its person can view any of its modules, and
 * it links to the first of them they can open. No UI imports, so tests can load it.
 */

/** Icons for entries that aren't a module of their own (see NAV_ICONS in module-icons.tsx). */
export type NavIconKey = ModuleKey | "purchase_orders";

export type NavEntry = {
  key: string;
  label: string;
  group: ModuleGroup;
  modules: readonly ModuleKey[];
  /** Fixed link, for an entry that is one screen inside a module (Purchase Orders). */
  href?: string;
  /** Icon to show: a module's, or one of the extra nav icons. Defaults to the first module's. */
  icon?: NavIconKey;
  /** Paths that light this entry, when they reach beyond its link (Inventory covers all of /inventory). */
  match?: readonly string[];
  /**
   * Section tabs, in order, when they differ from `modules`. A tab can also be a screen of its
   * own inside this section, guarded by another module (Job Cards → Payments, a page under
   * /job-sheets that needs the payments module). Such a screen counts for the entry: it shows,
   * links and lights up for anyone who can open it.
   */
  tabs?: readonly (ModuleKey | NavScreen)[];
  /** Label when only the first module is visible (Vehicles & Customers → Vehicles for garage roles). */
  soloLabel?: string;
};

/**
 * A section screen guarded by `module`, at its own URL. `needs` is a module the garage must also
 * have for the screen to make sense, whatever the person's own rights on it.
 */
export type NavScreen = { module: ModuleKey; href: string; label: string; needs?: ModuleKey };

const screenFits = (sc: NavScreen, garageModules: readonly ModuleKey[]) => !sc.needs || garageModules.includes(sc.needs);
const screensOf = (e: NavEntry): NavScreen[] => (e.tabs ?? []).filter((t): t is NavScreen => typeof t !== "string");

export const NAV_ENTRIES = [
  { key: "dashboard", label: "Dashboard", group: "operation", modules: ["dashboard"] },
  { key: "records", label: "Vehicles & Customers", soloLabel: "Vehicles", group: "operation", modules: ["vehicles", "customers"] },

  // Check-In, Inspections and QC show only when the garage turns them on (Settings → Workflow).
  {
    key: "service_order",
    label: "Job Cards",
    group: "service",
    modules: ["check_in", "inspections", "job_sheets", "qc", "delivery", "completed"],
    // Payments holds a completed vehicle until its bill is paid; it is part of this section, and
    // goes with it when the garage has no job cards.
    tabs: ["check_in", "inspections", "job_sheets", "qc", { module: "payments", href: "/job-sheets/payments", label: "Payments", needs: "job_sheets" }, "delivery", "completed"],
    icon: "job_sheets",
  },
  { key: "claims", label: "Insurance Claims", group: "service", modules: ["claims"] },
  { key: "estimates", label: "Estimates", group: "service", modules: ["estimates"] },
  { key: "rwr", label: "RWR", group: "service", modules: ["rwr"] },

  {
    key: "billing",
    label: "Payments & Invoices",
    group: "finance",
    modules: ["payments", "invoices"],
    // Invoices, money received, then unpaid invoices by age (its own page under /payments).
    tabs: ["invoices", "payments", { module: "payments", href: "/payments/outstanding", label: "Outstandings" }],
    icon: "invoices",
  },
  // Purchase Orders, the Reorder List, Part In and Returns share one tab bar (PURCHASE_TABS), so all light this item; Suppliers sit under Inventory.
  { key: "purchase_orders", label: "Purchase Orders", group: "finance", modules: ["inventory"], href: "/inventory/purchase-orders", icon: "purchase_orders", match: ["/inventory/purchase-orders", "/inventory/reorder", "/inventory/part-in", "/inventory/returns"] },

  {
    key: "supplier_bills",
    label: "Supplier Bills",
    group: "finance",
    modules: ["supplier_bills"],
    tabs: ["supplier_bills", { module: "supplier_bills", href: "/supplier-bills/payments", label: "Payments Made" }, { module: "supplier_bills", href: "/supplier-bills/owed", label: "Owed to Suppliers" }],
  },

  // Opens on the parts list and stays lit on suppliers too; Purchase Orders has its own entry.
  { key: "inventory", label: "Inventory", group: "inventory", modules: ["inventory"], match: ["/inventory"] },
  { key: "reports", label: "Reports", group: "inventory", modules: ["reports"] },

  { key: "engagement", label: "Customer Engagement", group: "customers", modules: ["campaigns", "feedback", "membership"] },

  { key: "staff", label: "Staff Management", group: "garage", modules: ["staff"] },
  { key: "attendance", label: "Attendance", group: "garage", modules: ["attendance"] },
  { key: "branches", label: "Branches", group: "garage", modules: ["branches"] },
  { key: "ai", label: "AI & Automation", group: "garage", modules: ["ai"] },
  { key: "settings", label: "Settings", group: "garage", modules: ["settings", "garage_profile", "subscription"] },
] as const satisfies readonly NavEntry[];

export type NavEntryKey = (typeof NAV_ENTRIES)[number]["key"];

export type NavItem = { key: string; label: string; href: string; icon: NavIconKey; match: string[] };
export type NavSection = { key: ModuleGroup; label: string; items: NavItem[] };

/**
 * Sidebar groups for the modules this person can see (already release- and access-filtered).
 * `garageModules` is everything the garage has (Access.modules), for screens that need more.
 * A visible module no entry claims (a later-release screen) gets its own item in its group,
 * so a new module never goes missing from navigation.
 */
export function buildNav(visible: readonly ModuleDef[], garageModules: readonly ModuleKey[]): NavSection[] {
  const byKey = new Map(visible.map((m) => [m.key, m]));
  const claimed = new Set<string>(NAV_ENTRIES.flatMap((e) => e.modules));
  return MODULE_GROUPS.map((g) => {
    const items: NavItem[] = [];
    for (const e of NAV_ENTRIES as readonly NavEntry[]) {
      if (e.group !== g.key) continue;
      const mods = e.modules.map((k) => byKey.get(k)).filter((m): m is ModuleDef => !!m);
      const screens = screensOf(e).filter((sc) => byKey.has(sc.module) && screenFits(sc, garageModules));
      if (mods.length === 0 && screens.length === 0) continue;
      items.push({
        key: e.key,
        label: e.soloLabel && screens.length === 0 && mods.length === 1 && mods[0]!.key === e.modules[0] ? e.soloLabel : e.label,
        // A section opens on its first tab (Payments & Invoices → Invoices), like PageTabs shows it.
        href: e.href ?? sectionTabs(e.key as NavEntryKey, visible, garageModules)[0]?.href ?? mods[0]?.href ?? screens[0]!.href,
        icon: e.icon ?? ((mods[0]?.key ?? screens[0]!.module) as ModuleKey),
        match: e.match ? [...e.match] : e.href ? [e.href] : [...mods.map((m) => m.href), ...screens.map((sc) => sc.href)],
      });
    }
    for (const m of visible) {
      if (m.group === g.key && !claimed.has(m.key)) items.push({ key: m.key, label: m.label, href: m.href, icon: m.key as ModuleKey, match: [m.href] });
    }
    return { key: g.key, label: g.label, items };
  }).filter((g) => g.items.length > 0);
}

/**
 * Which item is current: the one with the longest matching path, so /inventory/purchase-orders
 * lights Purchase Orders rather than Inventory.
 */
export function activeNavKey(items: readonly Pick<NavItem, "key" | "match">[], pathname: string): string | null {
  let best: { key: string; len: number } | null = null;
  for (const item of items) {
    for (const href of item.match) {
      const hit = pathname === href || pathname.startsWith(`${href}/`);
      if (hit && (!best || href.length > best.len)) best = { key: item.key, len: href.length };
    }
  }
  return best?.key ?? null;
}

/** Tabs across the pages one sidebar entry covers, limited to those this person can open. */
export function sectionTabs(entry: NavEntryKey, visible: readonly ModuleDef[], garageModules: readonly ModuleKey[]): { href: string; label: string }[] {
  const e: NavEntry = NAV_ENTRIES.find((x) => x.key === entry)!;
  const byKey = new Map(visible.map((m) => [m.key, m]));
  return (e.tabs ?? e.modules).flatMap((t) => {
    if (typeof t !== "string") return byKey.has(t.module) && screenFits(t, garageModules) ? [{ href: t.href, label: t.label }] : [];
    const m = byKey.get(t);
    return m ? [{ href: m.href, label: m.label }] : [];
  });
}
