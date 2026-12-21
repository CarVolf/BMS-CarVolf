import "server-only";
import { and, asc, desc, eq, ilike, isNotNull, or, sql } from "drizzle-orm";
import { customer, invoice, job, vehicle } from "@bms-carvolf/database/schema";
import { inGarage, liveInGarage } from "@bms-carvolf/database/scope";
import { can, type Access } from "@bms-carvolf/authorization/access";
import { formatINR } from "@bms-carvolf/utils/format";
import { db } from "../../server/db";
import { formatMobile } from "../../lib/validation";
import { EMPTY_RESULTS, JOB_MODULES, SEARCH_LIMIT, jobHref, parseQuery, type SearchHit, type SearchResults } from "./match";

export type SearchScope = { garageId: string; access: Access };

/** Letters and digits of a stored code, upper-cased, as SQL (matches `ParsedQuery.key`). */
const keyOf = (column: unknown) => sql`regexp_replace(upper(${column}), '[^A-Z0-9]', '', 'g')`;

/**
 * Header search across one garage. Every query filters by `scope.garageId`, and a group is only
 * searched when `scope.access` may view the page its results open on. `parseQuery` reduces the
 * input to letters and digits, so nothing typed can act as a LIKE wildcard.
 */
export async function searchGarage(scope: SearchScope, raw: string): Promise<SearchResults> {
  const q = parseQuery(raw);
  if (!q) return EMPTY_RESULTS;
  const g = scope.garageId;
  const { access } = scope;
  const contains = `%${q.key}%`;
  const starts = `${q.key}%`;

  const vehicles = async (): Promise<SearchHit[]> => {
    if (!can(access, "vehicles", "view")) return [];
    // A mobile also lists the vehicles its owner has: garage roles reach customers through them.
    const rows = await db
      .select({ id: vehicle.id, reg: vehicle.registrationNo, make: vehicle.make, model: vehicle.model, owner: customer.name })
      .from(vehicle)
      .innerJoin(customer, and(eq(customer.id, vehicle.customerId), eq(customer.garageId, g)))
      .where(liveInGarage(vehicle, g, or(ilike(vehicle.registrationKey, contains), q.phone ? ilike(customer.phone, `%${q.phone}%`) : undefined)))
      .orderBy(desc(eq(vehicle.registrationKey, q.key)), desc(ilike(vehicle.registrationKey, starts)), asc(vehicle.registrationKey))
      .limit(SEARCH_LIMIT);
    return rows.map((r) => ({ kind: "vehicle", id: r.id, title: r.reg, detail: `${r.make} ${r.model} · ${r.owner}`, href: `/vehicles/${r.id}` }));
  };

  const customers = async (): Promise<SearchHit[]> => {
    if (!q.phone || !can(access, "customers", "view")) return [];
    const rows = await db
      .select({ id: customer.id, name: customer.name, code: customer.code, phone: customer.phone })
      .from(customer)
      .where(liveInGarage(customer, g, ilike(customer.phone, `%${q.phone}%`)))
      .orderBy(asc(customer.name))
      .limit(SEARCH_LIMIT);
    return rows.map((r) => ({ kind: "customer", id: r.id, title: r.name, detail: `${formatMobile(r.phone)} · ${r.code}`, href: `/customers/${r.id}` }));
  };

  const jobs = async (): Promise<SearchHit[]> => {
    if (!JOB_MODULES.some((m) => can(access, m, "view"))) return [];
    const rows = await db
      .select({
        id: job.id,
        number: job.jobNumber,
        stage: job.stage,
        reg: vehicle.registrationNo,
        customer: customer.name,
        // The visit's latest job card; outer columns fully qualified (correlated subquery).
        workOrderId: sql<string | null>`(select w.id from work_order w where w.job_id = "job"."id" and w.garage_id = "job"."garage_id" order by w.created_at desc limit 1)`,
      })
      .from(job)
      .innerJoin(vehicle, and(eq(vehicle.id, job.vehicleId), eq(vehicle.garageId, g)))
      .innerJoin(customer, and(eq(customer.id, job.customerId), eq(customer.garageId, g)))
      .where(inGarage(job, g, sql`${keyOf(job.jobNumber)} like ${contains}`))
      .orderBy(desc(sql`${keyOf(job.jobNumber)} = ${q.key}`), desc(job.checkedInAt))
      .limit(SEARCH_LIMIT);
    return rows.flatMap((r) => {
      const href = jobHref(access, { id: r.id, stage: r.stage, workOrderId: r.workOrderId });
      return href ? [{ kind: "job" as const, id: r.id, title: r.number, detail: `${r.reg} · ${r.customer}`, href }] : [];
    });
  };

  const invoices = async (): Promise<SearchHit[]> => {
    if (!can(access, "invoices", "view")) return [];
    const rows = await db
      .select({ id: invoice.id, number: invoice.number, status: invoice.status, customer: invoice.customerName, total: invoice.total })
      .from(invoice)
      // Drafts have no number yet, so only issued and void invoices can match.
      .where(inGarage(invoice, g, isNotNull(invoice.number), sql`${keyOf(invoice.number)} like ${contains}`))
      .orderBy(desc(sql`${keyOf(invoice.number)} = ${q.key}`), desc(invoice.issuedAt))
      .limit(SEARCH_LIMIT);
    return rows.map((r) => ({
      kind: "invoice",
      id: r.id,
      title: r.number ?? "",
      detail: [r.customer, formatINR(r.total / 100), r.status === "void" ? "Void" : null].filter(Boolean).join(" · "),
      href: `/invoices/${r.id}`,
    }));
  };

  const [v, c, j, i] = await Promise.all([vehicles(), customers(), jobs(), invoices()]);
  return { vehicles: v, customers: c, jobs: j, invoices: i };
}
