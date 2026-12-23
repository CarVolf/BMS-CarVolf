import "server-only";
import { is } from "drizzle-orm";
import { toSnakeCase } from "drizzle-orm/casing";
import { getTableConfig, PgTable, type PgColumn } from "drizzle-orm/pg-core";
import * as schema from "@bms-carvolf/database/schema";

/*
 * What a garage backup holds and what a restore replaces (docs/architecture/garage-backup-and-caching.md).
 * Every table in the schema is named here, once. tests/guardrails/backup-tables.test.ts fails when a
 * new table isn't, so a schema change can't silently fall out of backups.
 *
 *   restore    backed up, and replaced on restore
 *   reference  backed up for the record, never written back (people, access, the audit trail)
 *   skip       not backed up: platform-controlled, global, runtime state, or the backups themselves
 *
 * Tables with a garage_id are read by it. Child tables without one are read through their parent
 * (`parent`: the child's column that points at the parent's id).
 */

type Scope = { by: "garage" } | { by: "parent"; column: string; parent: string } | { by: "garage-row" };
type Entry =
  | { mode: "restore"; scope: Scope }
  | { mode: "reference"; scope: Scope }
  | { mode: "skip"; why: "platform" | "global" | "runtime" | "auth" | "backup" };

const G: Scope = { by: "garage" };
const child = (column: string, parent: string): Scope => ({ by: "parent", column, parent });

export const BACKUP_TABLES: Record<string, Entry> = {
  // Customers and vehicles
  customer: { mode: "restore", scope: G },
  vehicle: { mode: "restore", scope: G },
  vehicle_ownership: { mode: "restore", scope: G },
  // Garage set-up the garage owns
  garage_setting: { mode: "restore", scope: G },
  tax_rate: { mode: "restore", scope: G },
  bay: { mode: "restore", scope: G },
  garage_service: { mode: "restore", scope: G },
  holiday: { mode: "restore", scope: G },
  leave_request: { mode: "restore", scope: G },
  staff_attendance: { mode: "restore", scope: G },
  // Inventory (stock_level and stock_movement are restored together as one snapshot)
  garage_part_category: { mode: "restore", scope: G },
  garage_part_brand: { mode: "restore", scope: G },
  part: { mode: "restore", scope: G },
  part_compatibility: { mode: "restore", scope: child("part_id", "part") },
  stock_level: { mode: "restore", scope: G },
  stock_batch: { mode: "restore", scope: G },
  stock_movement: { mode: "restore", scope: G },
  stock_count: { mode: "restore", scope: G },
  stock_count_line: { mode: "restore", scope: G },
  supplier: { mode: "restore", scope: G },
  purchase_order: { mode: "restore", scope: G },
  purchase_order_line: { mode: "restore", scope: child("purchase_order_id", "purchase_order") },
  supplier_return: { mode: "restore", scope: G },
  supplier_return_line: { mode: "restore", scope: G },
  supplier_bill: { mode: "restore", scope: G },
  supplier_bill_line: { mode: "restore", scope: G },
  supplier_payment: { mode: "restore", scope: G },
  supplier_payment_allocation: { mode: "restore", scope: G },
  supplier_credit_allocation: { mode: "restore", scope: G },
  stock_transfer: { mode: "restore", scope: G },
  stock_transfer_line: { mode: "restore", scope: G },
  garage_service_part: { mode: "restore", scope: G },
  // Service
  job: { mode: "restore", scope: G },
  job_event: { mode: "restore", scope: G },
  inspection: { mode: "restore", scope: G },
  inspection_item: { mode: "restore", scope: child("inspection_id", "inspection") },
  estimate: { mode: "restore", scope: G },
  estimate_line: { mode: "restore", scope: child("estimate_id", "estimate") },
  work_order: { mode: "restore", scope: G },
  work_order_task: { mode: "restore", scope: child("work_order_id", "work_order") },
  work_order_line: { mode: "restore", scope: child("work_order_id", "work_order") },
  work_order_recommendation: { mode: "restore", scope: G },
  work_order_inspection_point: { mode: "restore", scope: G },
  job_rating: { mode: "restore", scope: G },
  qc_check: { mode: "restore", scope: G },
  qc_check_item: { mode: "restore", scope: child("qc_check_id", "qc_check") },
  delivery: { mode: "restore", scope: G },
  gate_pass: { mode: "restore", scope: G },
  rwr_case: { mode: "restore", scope: G },
  // Finance
  insurance_claim: { mode: "restore", scope: G },
  claim_line: { mode: "restore", scope: G },
  invoice: { mode: "restore", scope: G },
  invoice_line: { mode: "restore", scope: child("invoice_id", "invoice") },
  payment: { mode: "restore", scope: G },
  payment_allocation: { mode: "restore", scope: child("payment_id", "payment") },
  // Files (metadata; the photo files themselves go to Drive separately) and numbering
  attachment: { mode: "restore", scope: G },
  document_sequence: { mode: "restore", scope: G },

  // People, access and the audit trail: kept as they are now, so a restore never gives anyone access back.
  garage: { mode: "reference", scope: { by: "garage-row" } },
  branch: { mode: "reference", scope: G },
  role: { mode: "reference", scope: G },
  staff: { mode: "reference", scope: G },
  staff_branch: { mode: "reference", scope: child("staff_id", "staff") },
  branch_product: { mode: "reference", scope: G },
  activity_log: { mode: "reference", scope: G },

  // Platform-controlled: a garage must never restore its way back to an old plan or trial.
  garage_subscription: { mode: "skip", why: "platform" },
  garage_addon: { mode: "skip", why: "platform" },
  garage_module_override: { mode: "skip", why: "platform" },
  garage_product: { mode: "skip", why: "platform" },
  garage_service_category_exclusion: { mode: "skip", why: "platform" },
  garage_change_request: { mode: "skip", why: "platform" },
  change_request_file: { mode: "skip", why: "platform" },
  platform_payment: { mode: "skip", why: "platform" },
  support_grant: { mode: "skip", why: "platform" },
  directory_grant: { mode: "skip", why: "platform" },
  support_access_code: { mode: "skip", why: "platform" },
  // Runtime state
  notification: { mode: "skip", why: "runtime" },
  outbox_event: { mode: "skip", why: "runtime" },
  push_delivery: { mode: "skip", why: "runtime" },
  api_idempotency: { mode: "skip", why: "runtime" },
  security_event: { mode: "skip", why: "runtime" },
  // The backups themselves
  garage_backup: { mode: "skip", why: "backup" },
  garage_backup_connection: { mode: "skip", why: "backup" },
  garage_backup_file: { mode: "skip", why: "backup" },
  // Sign-in
  user: { mode: "skip", why: "auth" },
  session: { mode: "skip", why: "auth" },
  account: { mode: "skip", why: "auth" },
  verification: { mode: "skip", why: "auth" },
  two_factor: { mode: "skip", why: "auth" },
  device: { mode: "skip", why: "auth" },
  rate_limit: { mode: "skip", why: "auth" },
  // Platform masters and console tables, shared by every garage
  platform_role: { mode: "skip", why: "global" },
  platform_admin: { mode: "skip", why: "global" },
  platform_setting: { mode: "skip", why: "global" },
  plan: { mode: "skip", why: "global" },
  plan_module: { mode: "skip", why: "global" },
  plan_addon: { mode: "skip", why: "global" },
  plan_service: { mode: "skip", why: "global" },
  addon: { mode: "skip", why: "global" },
  owner_email: { mode: "skip", why: "global" },
  state: { mode: "skip", why: "global" },
  city: { mode: "skip", why: "global" },
  fuel_master: { mode: "skip", why: "global" },
  transmission_master: { mode: "skip", why: "global" },
  vehicle_segment_master: { mode: "skip", why: "global" },
  vehicle_make: { mode: "skip", why: "global" },
  vehicle_model: { mode: "skip", why: "global" },
  vehicle_variant: { mode: "skip", why: "global" },
  service_category: { mode: "skip", why: "global" },
  service_master: { mode: "skip", why: "global" },
  service_master_part: { mode: "skip", why: "global" },
  part_category_master: { mode: "skip", why: "global" },
  part_brand_master: { mode: "skip", why: "global" },
  insurer: { mode: "skip", why: "global" },
  insurer_office: { mode: "skip", why: "global" },
  facility_master: { mode: "skip", why: "global" },
  inventory_master: { mode: "skip", why: "global" },
  inventory_master_fit: { mode: "skip", why: "global" },
};

/** Garage settings a restore leaves as they are: the backup schedule itself. */
export const KEPT_SETTING_KEYS = ["backup"];

export type ForeignKeyInfo = {
  column: string;
  refTable: string;
  refColumn: string;
  notNull: boolean;
  onDelete: string;
};

export type TableInfo = {
  name: string;
  mode: "restore" | "reference";
  scope: Scope;
  /** Columns written on insert (generated columns left out). */
  columns: string[];
  hasGarageId: boolean;
  foreignKeys: ForeignKeyInfo[];
};

/** Every table in the schema, by its SQL name. */
export function schemaTables(): Map<string, PgTable> {
  const out = new Map<string, PgTable>();
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) out.set(getTableConfig(value).name, value);
  }
  return out;
}

/** The column's SQL name: the database runs with casing "snake_case", so a column named by its key is snake-cased. */
export function sqlName(c: PgColumn): string {
  return c.keyAsName ? toSnakeCase(c.name) : c.name;
}

function info(name: string, table: PgTable, entry: Extract<Entry, { scope: Scope }>): TableInfo {
  const cfg = getTableConfig(table);
  const byName = new Map<string, PgColumn>(cfg.columns.map((c) => [sqlName(c), c]));
  const foreignKeys: ForeignKeyInfo[] = [];
  for (const fk of cfg.foreignKeys) {
    const ref = fk.reference();
    // Every foreign key in this schema is single-column.
    if (ref.columns.length !== 1) throw new Error(`Backup: ${name} has a composite foreign key, which restore doesn't handle.`);
    const column = sqlName(ref.columns[0]!);
    foreignKeys.push({
      column,
      refTable: getTableConfig(ref.foreignTable).name,
      refColumn: sqlName(ref.foreignColumns[0]!),
      notNull: byName.get(column)?.notNull ?? false,
      onDelete: fk.onDelete ?? "no action",
    });
  }
  return {
    name,
    mode: entry.mode,
    scope: entry.scope,
    columns: cfg.columns.filter((c) => !c.generated && !c.generatedIdentity).map(sqlName),
    hasGarageId: byName.has("garage_id"),
    foreignKeys,
  };
}

/**
 * Backed-up tables, parents before children (by foreign keys between restored tables), so inserts
 * run in this order and deletes in reverse. Reference tables come last; they are only read.
 */
export function backupPlan(): TableInfo[] {
  const tables = schemaTables();
  const all: TableInfo[] = [];
  for (const [name, entry] of Object.entries(BACKUP_TABLES)) {
    if (entry.mode === "skip") continue;
    const table = tables.get(name);
    if (!table) throw new Error(`Backup: table ${name} is listed but not in the schema.`);
    all.push(info(name, table, entry));
  }
  const restored = all.filter((t) => t.mode === "restore");
  const names = new Set(restored.map((t) => t.name));
  const deps = new Map(restored.map((t) => [t.name, new Set(t.foreignKeys.map((f) => f.refTable).filter((r) => names.has(r) && r !== t.name))]));
  const ordered: TableInfo[] = [];
  const placed = new Set<string>();
  while (ordered.length < restored.length) {
    const next = restored.filter((t) => !placed.has(t.name) && [...deps.get(t.name)!].every((d) => placed.has(d)));
    if (next.length === 0) throw new Error("Backup: restored tables have a foreign-key cycle; restore can't order them.");
    for (const t of next.sort((a, b) => a.name.localeCompare(b.name))) {
      ordered.push(t);
      placed.add(t.name);
    }
  }
  return [...ordered, ...all.filter((t) => t.mode === "reference")];
}
