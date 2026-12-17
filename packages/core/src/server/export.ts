import "server-only";
import type { ModuleKey, PlatformArea } from "@bms-carvolf/config/modules";
import { toCsv } from "../lib/csv";
import { parseListParams, type ListParams } from "../lib/list-params";
import { db } from "./db";
import { logActivity } from "./audit";
import { assertCan, assertPlatform, ForbiddenError, type GarageContext, type PlatformContext } from "./auth/session";
import { logPlatformActivity } from "./platform-audit";
import { limitByUser, RATE_LIMITS, tooManyResponse } from "./rate-limit";

/*
 * CSV exports for list screens. Every export route is a GET handler that calls exportCsv (or
 * exportPlatformCsv for the console), which:
 *   1. re-checks the module's "export" right (403 otherwise; hiding the button is not the check),
 *   2. rate-limits per user (RATE_LIMITS.exportUser, 429 with Retry-After),
 *   3. runs `build` with the request's search params, so the CSV matches the list's filters,
 *   4. writes an activity_log entry with action "export",
 *   5. returns text/csv with a BOM (Excel reads UTF-8, ₹ and Devanagari names) and a dated filename.
 * Cells go through toCsv, so text a spreadsheet would run as a formula is escaped.
 *
 * List exports reuse the list query: `listX(exportListParams(sp, X_SORT), filters, ctx)`. The
 * optional last argument (`scope`) is the context exportCsv already authorised; pages leave it
 * out and the query runs requireModule itself.
 */

type Cell = string | number | null | undefined;

/** Rows a list export returns at most. Lists that can grow past this say so in the audit entry. */
export const EXPORT_ROW_LIMIT = 5000;

export type ExportBuild = ({ header: string[]; rows: Cell[][] } | { csv: string }) & {
  /** Activity log entry; `summary` reads like "Exported 42 invoices (Baner)". */
  audit: { entityType: string; summary: string };
};

type ExportOptions<C> = {
  /** The incoming request; its search params are the list's filters. */
  request?: Request;
  /** File name before the date, e.g. `invoices-${ctx.branch.code}`. Anything but letters, digits and "-" is dropped. */
  filename: (ctx: C) => string;
  build: (ctx: C, searchParams: URLSearchParams) => Promise<ExportBuild> | ExportBuild;
};

/** Garage list export guarded by `module`.export, and `allow` when given (403 when it says no). */
export function exportCsv(opts: ExportOptions<GarageContext> & { module: ModuleKey; allow?: (ctx: GarageContext) => boolean }): Promise<Response> {
  return run(
    opts,
    async () => {
      const ctx = await assertCan(opts.module, "export");
      if (opts.allow && !opts.allow(ctx)) throw new ForbiddenError();
      return ctx;
    },
    (ctx, audit) => logActivity(db, ctx, { action: "export", ...audit }),
  );
}

/** Platform console export guarded by the console area. */
export function exportPlatformCsv(opts: ExportOptions<PlatformContext> & { area: PlatformArea }): Promise<Response> {
  return run(opts, () => assertPlatform(opts.area), (ctx, audit) => logPlatformActivity(db, ctx, null, { action: "export", ...audit }));
}

export type FileBuild = { body: Uint8Array; audit: ExportBuild["audit"] };

/** File types a platform file download can return. */
const FILE_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;

/**
 * Platform console download of a generated file (an .xlsx template): the same checks, rate limit
 * and audit entry as exportPlatformCsv. `superAdmin` refuses console users who aren't Super Admins.
 */
export function exportPlatformFile(
  opts: Omit<ExportOptions<PlatformContext>, "build"> & {
    area: PlatformArea;
    superAdmin?: boolean;
    type: keyof typeof FILE_TYPES;
    build: (ctx: PlatformContext, searchParams: URLSearchParams) => Promise<FileBuild> | FileBuild;
  },
): Promise<Response> {
  return respond(
    opts,
    () => assertPlatform(opts.area, { superAdmin: opts.superAdmin }),
    (ctx, audit) => logPlatformActivity(db, ctx, null, { action: "export", ...audit }),
    async (ctx, sp) => {
      const built = await opts.build(ctx, sp);
      return { body: built.body, audit: built.audit, type: FILE_TYPES[opts.type], ext: opts.type };
    },
  );
}

type Body = { body: string | Uint8Array; type: string; ext: string; audit: ExportBuild["audit"] };

function run<C extends { user: { id: string } }>(
  opts: ExportOptions<C>,
  authorise: () => Promise<C>,
  audit: (ctx: C, entry: ExportBuild["audit"]) => Promise<void>,
): Promise<Response> {
  return respond(opts, authorise, audit, async (ctx, sp) => {
    const built = await opts.build(ctx, sp);
    const csv = "csv" in built ? built.csv : toCsv(built.header, built.rows);
    return { body: `\ufeff${csv}`, type: "text/csv; charset=utf-8", ext: "csv", audit: built.audit };
  });
}

async function respond<C extends { user: { id: string } }>(
  opts: { request?: Request; filename: (ctx: C) => string },
  authorise: () => Promise<C>,
  audit: (ctx: C, entry: ExportBuild["audit"]) => Promise<void>,
  build: (ctx: C, searchParams: URLSearchParams) => Promise<Body>,
): Promise<Response> {
  let ctx: C;
  try {
    ctx = await authorise();
  } catch (err) {
    if (err instanceof ForbiddenError) return new Response(err.message, { status: 403, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    throw err;
  }
  const limited = await limitByUser("export", ctx.user.id, RATE_LIMITS.exportUser);
  if (!limited.allowed) return tooManyResponse(limited, "exports");

  const searchParams = opts.request ? new URL(opts.request.url).searchParams : new URLSearchParams();
  const built = await build(ctx, searchParams);
  await audit(ctx, built.audit);

  const base = opts.filename(ctx).replace(/[^A-Za-z0-9-]/g, "") || "export";
  return new Response(built.body as BodyInit, {
    headers: {
      "content-type": built.type,
      "content-disposition": `attachment; filename="${base}-${todayIST()}.${built.ext}"`,
      "cache-control": "no-store",
    },
  });
}

/** Today's date in India (YYYY-MM-DD) for file names. */
function todayIST(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

/**
 * The list's own ?q=&sort= parsing, without pagination: page 1 and EXPORT_ROW_LIMIT rows,
 * so an export reuses the list query and its sort.
 */
export function exportListParams(searchParams: URLSearchParams, allowedSort: readonly string[] = []): ListParams {
  return { ...parseListParams(Object.fromEntries(searchParams), allowedSort), page: 1, size: EXPORT_ROW_LIMIT };
}

/** "42 invoices", or "5,000 of 7,210 invoices" when the row limit cut the export short. */
export function exportedCount(rows: number, total: number, singular: string, plural = `${singular}s`): string {
  const n = (v: number) => v.toLocaleString("en-IN");
  const noun = total === 1 ? singular : plural;
  return total > rows ? `${n(rows)} of ${n(total)} ${noun}` : `${n(rows)} ${rows === 1 ? singular : plural}`;
}

/** A single string param, trimmed; undefined when empty. */
export const param = (sp: URLSearchParams, key: string) => sp.get(key)?.trim() || undefined;

/** ISO date (YYYY-MM-DD) in India time from an ISO timestamp, or "". */
export function isoDateIST(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(d.getTime()) ? "" : todayIST(d);
}

/** "YYYY-MM-DD HH:mm" in India time from an ISO timestamp, or "". Spreadsheets read it as a date-time. */
export function isoDateTimeIST(value: string | Date | null | undefined): string {
  if (!value) return "";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "";
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${todayIST(d)} ${time}`;
}

/** Yes/No for boolean columns. */
export const yesNo = (v: boolean) => (v ? "Yes" : "No");
