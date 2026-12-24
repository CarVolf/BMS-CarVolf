"use server";

import { updateTag } from "next/cache";
import { z } from "zod";
import { db } from "../../../server/db";
import { assertPlatform } from "../../../server/auth/session";
import { logPlatformActivity } from "../../../server/platform-audit";
import type { ActionResult } from "../../../lib/action";
import { IMPORT_LISTS, type MasterListKind } from "./import-columns";
import { runImportIn, type ImportReport } from "./import-engine";
import { IMPORT_CELL_LIMIT, IMPORT_COLUMN_LIMIT, IMPORT_ROW_LIMIT } from "./import-format";
import { MASTER_TAGS, pgCode, plural, refused } from "./server";
import { DELETE_ALL_KINDS } from "./schemas";

/*
 * Import a master list from a CSV or Excel file the browser has read into rows of text
 * (import-ui.tsx). Same right as adding and editing the list; the preview changes nothing, and
 * the import keeps every row or none.
 */

const input = z.object({
  kind: z.enum(DELETE_ALL_KINDS),
  fileName: z.string().max(200).default(""),
  grid: z
    .array(z.array(z.string().max(IMPORT_CELL_LIMIT, `Keep each cell under ${IMPORT_CELL_LIMIT.toLocaleString("en-IN")} characters.`)).max(IMPORT_COLUMN_LIMIT, `Keep the file to ${IMPORT_COLUMN_LIMIT} columns.`))
    // Header row plus the data rows.
    .max(IMPORT_ROW_LIMIT + 1, `Import at most ${IMPORT_ROW_LIMIT.toLocaleString("en-IN")} rows at a time. Split the file and import each part.`),
});
type Input = z.input<typeof input>;

class Rollback extends Error {
  constructor(readonly report: ImportReport) {
    super("rollback");
  }
}

async function authorise(kind: MasterListKind) {
  const list = IMPORT_LISTS[kind];
  return assertPlatform(list.area, list.superAdmin ? { superAdmin: true } : undefined);
}

function parse(raw: Input): ActionResult<z.output<typeof input>> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "This file can't be read." };
  return { ok: true, data: parsed.data };
}

const failed = (err: unknown): ActionResult<never> | null => {
  if (pgCode(err) === "23505") return { ok: false, message: "Two rows clash with each other or with the master. Check the file for repeated names and try again." };
  if (pgCode(err) === "23503") return { ok: false, message: "A linked record changed while importing. Refresh and try again." };
  return null;
};

/** Run the import and roll it back: what it would add, update and refuse. */
export async function previewImport(raw: Input): Promise<ActionResult<ImportReport>> {
  const p = parse(raw);
  if (!p.ok) return p;
  let ctx;
  try {
    ctx = await authorise(p.data.kind);
  } catch (err) {
    return refused(err);
  }
  try {
    await db.transaction(async (tx) => {
      throw new Rollback(await runImportIn(tx, ctx, p.data.kind, p.data.grid));
    });
  } catch (err) {
    if (err instanceof Rollback) return { ok: true, data: err.report };
    const f = failed(err);
    if (f) return f;
    throw err;
  }
  return { ok: false, message: "This file can't be read." };
}

/**
 * Import every row, or none when any row has an error (`imported` false, with the report to show).
 * One audit entry per row, plus a summary.
 */
export async function runImport(raw: Input): Promise<ActionResult<{ imported: boolean; report: ImportReport }>> {
  const p = parse(raw);
  if (!p.ok) return p;
  const { kind, grid, fileName } = p.data;
  const list = IMPORT_LISTS[kind];
  let ctx;
  try {
    ctx = await authorise(kind);
  } catch (err) {
    return refused(err);
  }
  let report: ImportReport;
  try {
    report = await db.transaction(async (tx) => {
      const r = await runImportIn(tx, ctx, kind, grid);
      if (r.fileError || r.errors.length) throw new Rollback(r);
      if (r.added || r.updated) {
        await logPlatformActivity(tx, ctx, null, {
          action: "update",
          entityType: "master_import",
          summary: `Imported ${list.title}${fileName ? ` from ${fileName}` : ""}: ${r.added} added, ${r.updated} updated, ${r.unchanged} unchanged`,
          after: { kind, fileName, rows: r.rows, added: r.added, updated: r.updated, unchanged: r.unchanged },
        });
      }
      return r;
    });
  } catch (err) {
    if (err instanceof Rollback) {
      const r = err.report;
      return { ok: true, data: { imported: false, report: r }, message: r.fileError ?? `Nothing imported: ${plural(r.errors.length, "error")} to fix first.` };
    }
    const f = failed(err);
    if (f) return f;
    throw err;
  }
  if (list.area === "vehicle_master") updateTag(MASTER_TAGS.vehicles);
  if (list.area === "locations") updateTag(MASTER_TAGS.locations);
  if (!report.added && !report.updated) return { ok: true, data: { imported: true, report }, message: "Nothing to change: every row matches the master." };
  return { ok: true, data: { imported: true, report }, message: `Imported ${list.title}: ${report.added} added, ${report.updated} updated.` };
}
