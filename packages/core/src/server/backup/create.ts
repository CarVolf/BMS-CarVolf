import "server-only";
import { eq, sql } from "drizzle-orm";
import { garage, garageBackup } from "@bms-carvolf/database/schema";
import { db } from "../db";
import type { DbOrTx } from "../db/types";
import { BACKUP_FORMAT, currentSchemaTag, packBackup, type BackupKind, type TableRows } from "./format";
import { backupPlan, type TableInfo } from "./tables";

/*
 * Taking a backup: every backed-up table's rows for one garage, read in one repeatable-read,
 * read-only transaction so the file is a consistent snapshot (an invoice and its lines, stock levels
 * and their movements, always agree). Rows come out of Postgres as JSON text and go into the file
 * unparsed.
 */

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The WHERE clause that picks one garage's rows of a table. */
export function garageFilter(t: TableInfo, garageId: string, alias = "r") {
  switch (t.scope.by) {
    case "garage":
      return sql`${sql.raw(alias)}.garage_id = ${garageId}::uuid`;
    case "garage-row":
      return sql`${sql.raw(alias)}.id = ${garageId}::uuid`;
    case "parent":
      return sql`${sql.raw(`${alias}.${q(t.scope.column)}`)} in (select p.id from ${sql.raw(q(t.scope.parent))} p where p.garage_id = ${garageId}::uuid)`;
  }
}

export async function readGarageRows(tx: DbOrTx, garageId: string): Promise<{ rows: TableRows; tables: Record<string, { rows: number; columns: string[] }> }> {
  const rows: TableRows = new Map();
  const tables: Record<string, { rows: number; columns: string[] }> = {};
  for (const t of backupPlan()) {
    // ::jsonb::text keeps every row on one line (a json column could hold line breaks).
    const result = await tx.execute<{ j: string }>(sql`select row_to_json(r)::jsonb::text as j from ${sql.raw(q(t.name))} r where ${garageFilter(t, garageId)}`);
    const list = result.rows.map((r) => r.j);
    rows.set(t.name, list);
    tables[t.name] = { rows: list.length, columns: t.columns };
  }
  return { rows, tables };
}

export type CreatedBackup = { createdAt: Date; id: string; sizeBytes: number; rowCounts: Record<string, number>; file: Buffer };

/**
 * Takes a backup of one garage and stores it (garage_backup). The caller has authorised it. Returns
 * the file too, so the caller can send it on to Google Drive without reading it back.
 */
export async function createBackup(opts: { garageId: string; kind: BackupKind; userId: string | null }): Promise<CreatedBackup> {
  const [g] = await db.select({ code: garage.code, name: garage.name }).from(garage).where(eq(garage.id, opts.garageId));
  if (!g) throw new Error("Garage not found.");
  const snapshot = await db.transaction(async (tx) => readGarageRows(tx, opts.garageId), { isolationLevel: "repeatable read", accessMode: "read only" });
  const createdAt = new Date();
  const file = packBackup(
    { garageId: opts.garageId, garageCode: g.code, garageName: g.name, kind: opts.kind, createdAt: createdAt.toISOString(), createdBy: opts.userId, tables: snapshot.tables },
    snapshot.rows,
  );
  const rowCounts = Object.fromEntries(Object.entries(snapshot.tables).map(([k, v]) => [k, v.rows]));
  const [row] = await db
    .insert(garageBackup)
    .values({
      garageId: opts.garageId,
      kind: opts.kind,
      status: "ready",
      format: BACKUP_FORMAT,
      schemaTag: currentSchemaTag(),
      rowCounts,
      sizeBytes: file.length,
      data: file,
      createdBy: opts.userId,
      createdAt,
    })
    .returning({ id: garageBackup.id });
  return { createdAt, id: row!.id, sizeBytes: file.length, rowCounts, file };
}

/** A backup that failed, so the Backups page and the schedule can show it. */
export async function recordFailedBackup(opts: { garageId: string; kind: BackupKind; userId: string | null; error: string }) {
  await db.insert(garageBackup).values({
    garageId: opts.garageId,
    kind: opts.kind,
    status: "failed",
    format: BACKUP_FORMAT,
    schemaTag: "",
    error: opts.error.slice(0, 500),
    createdBy: opts.userId,
  });
}
