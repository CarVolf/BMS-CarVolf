import "server-only";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../../../server/db";
import { branch, changeRequestFile, city, garage, garageChangeRequest, plan, state, user } from "@bms-carvolf/database/schema";
import { gstinChecksumValid } from "../../../lib/validation";
import { CHANGE_STATUSES, fieldDef, validateRequestedValue, type ChangeStatus, type ValueKind } from "./schemas";
import { currentMatchesFiled, readCurrentValue } from "./service";
import { paymentsForPlanRequests } from "../payments/queries";
import { formatINR } from "@bms-carvolf/utils/format";

export type DisplayValue = { text: string; mono?: boolean; empty?: boolean };

export type ApprovalCard = {
  id: string;
  status: ChangeStatus;
  garage: { id: string; name: string; code: string };
  branchName: string | null;
  type: string;
  label: string;
  requestedBy: string | null;
  createdAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  /** CarVolf's supporting file on the decision (name and size only; the bytes are served by the file route). */
  file: { name: string; size: number } | null;
  current: DisplayValue;
  requested: DisplayValue;
  /** Value when the request was filed, shown when it differs from today's. */
  filed: DisplayValue;
  stale: boolean;
  targetMissing: boolean;
  invalid: string | null;
  warnings: string[];
  /** Plan requests: whether the garage has paid CarVolf for it. */
  payment: string | null;
};

const reviewer = alias(user, "reviewer");

type Lookups = { states: Map<string, { name: string; gstCode: string }>; cities: Map<string, string>; plans: Map<string, string> };

function idsIn(values: unknown[], key: string): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (typeof v === "string" && key === "planId") out.add(v);
    else if (v && typeof v === "object") {
      const id = (v as Record<string, unknown>)[key];
      if (typeof id === "string") out.add(id);
    }
  }
  return [...out].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
}

async function loadLookups(values: unknown[]): Promise<Lookups> {
  const stateIds = idsIn(values, "stateId");
  const cityIds = idsIn(values, "cityId");
  const planIds = idsIn(values, "planId");
  const [states, cities, plans] = await Promise.all([
    stateIds.length ? db.select({ id: state.id, name: state.name, gstCode: state.gstCode }).from(state).where(inArray(state.id, stateIds)) : [],
    cityIds.length ? db.select({ id: city.id, name: city.name }).from(city).where(inArray(city.id, cityIds)) : [],
    planIds.length ? db.select({ id: plan.id, name: plan.name }).from(plan).where(inArray(plan.id, planIds)) : [],
  ]);
  return {
    states: new Map(states.map((s) => [s.id, { name: s.name, gstCode: s.gstCode }])),
    cities: new Map(cities.map((c) => [c.id, c.name])),
    plans: new Map(plans.map((p) => [p.id, p.name])),
  };
}

const CYCLE_LABELS: Record<string, string> = { monthly: "Monthly", yearly: "Yearly", infinite: "Infinite" };

/** GSTIN as 27 AAPFU 0939F 1ZV, addresses as one line, plans by name. */
export function formatValue(kind: ValueKind, value: unknown, lookups: Lookups): DisplayValue {
  if (value == null || value === "") return { text: "Not set", empty: true };
  if (kind === "gstin" && typeof value === "string") {
    return { text: gstinChecksumValid(value) ? `${value.slice(0, 2)} ${value.slice(2, 7)} ${value.slice(7, 11)}${value.slice(11, 12)} ${value.slice(12)}` : value, mono: true };
  }
  if (kind === "address" && typeof value === "object") {
    const a = value as Record<string, unknown>;
    const cityName = typeof a.cityId === "string" ? lookups.cities.get(a.cityId) : undefined;
    const stateName = typeof a.stateId === "string" ? lookups.states.get(a.stateId)?.name : undefined;
    const tail = [stateName, a.pincode].filter(Boolean).join(" ");
    const text = [a.addressLine1, a.addressLine2, cityName, tail].filter(Boolean).join(", ");
    return text ? { text } : { text: "Not set", empty: true };
  }
  if (kind === "plan") {
    const planId = typeof value === "string" ? value : ((value as { planId?: string }).planId ?? "");
    const cycle = typeof value === "object" ? (value as { cycle?: string }).cycle : undefined;
    const name = lookups.plans.get(planId) ?? "Unknown plan";
    return { text: cycle ? `${name} · ${CYCLE_LABELS[cycle] ?? cycle}` : name };
  }
  return { text: typeof value === "string" ? value : JSON.stringify(value) };
}

export async function approvalCounts(): Promise<Record<ChangeStatus, number>> {
  // tenant-scope: console approvals queue spans every garage
  const rows = await db.select({ status: garageChangeRequest.status, n: count() }).from(garageChangeRequest).groupBy(garageChangeRequest.status);
  const out = Object.fromEntries(CHANGE_STATUSES.map((s) => [s, 0])) as Record<ChangeStatus, number>;
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export async function listApprovals(status: ChangeStatus, page: number, size: number): Promise<{ rows: ApprovalCard[]; total: number }> {
  const where = eq(garageChangeRequest.status, status);
  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        req: garageChangeRequest,
        garageName: garage.name,
        garageCode: garage.code,
        branchName: branch.name,
        branchStateId: branch.stateId,
        requestedBy: user.name,
        reviewedBy: reviewer.name,
        fileName: changeRequestFile.fileName,
        fileSize: changeRequestFile.size,
      })
      .from(garageChangeRequest)
      .innerJoin(garage, eq(garage.id, garageChangeRequest.garageId))
      .leftJoin(branch, and(eq(garageChangeRequest.entityType, "branch"), eq(branch.id, garageChangeRequest.entityId), eq(branch.garageId, garageChangeRequest.garageId)))
      .leftJoin(user, eq(user.id, garageChangeRequest.requestedBy))
      .leftJoin(reviewer, eq(reviewer.id, garageChangeRequest.reviewedBy))
      .leftJoin(changeRequestFile, eq(changeRequestFile.requestId, garageChangeRequest.id))
      .where(where)
      // Oldest first while waiting (first come, first served); newest first once decided.
      .orderBy(status === "pending" ? garageChangeRequest.createdAt : desc(garageChangeRequest.reviewedAt), garageChangeRequest.id)
      .limit(size)
      .offset((page - 1) * size),
    // tenant-scope: console approvals queue spans every garage
    db.select({ n: count() }).from(garageChangeRequest).where(where),
  ]);

  const live = await Promise.all(rows.map((r) => (status === "pending" ? readCurrentValue(db, r.req) : Promise.resolve({ exists: true, value: r.req.currentValue }))));
  const lookups = await loadLookups([
    ...rows.flatMap((r) => [r.req.currentValue, r.req.requestedValue, { stateId: r.branchStateId }]),
    ...live.map((l) => l.value),
  ]);

  const planRows = rows.filter((r) => r.req.entityType === "subscription");
  const payments = await paymentsForPlanRequests([...new Set(planRows.map((r) => r.req.garageId))], planRows.map((r) => r.req.id));

  const cards = rows.map((r, i): ApprovalCard => {
    const req = r.req;
    const def = fieldDef(req.entityType, req.field);
    const kind = def?.kind ?? "text";
    const now = live[i]!;
    const stale = status === "pending" && now.exists && !currentMatchesFiled(req.entityType, req.field, now.value, req.currentValue);
    const check = status === "pending" ? validateRequestedValue(req.entityType, req.field, req.requestedValue) : null;
    const warnings: string[] = [];
    if (kind === "gstin" && req.entityType === "branch" && typeof req.requestedValue === "string" && r.branchStateId) {
      const st = lookups.states.get(r.branchStateId);
      if (st && req.requestedValue.slice(0, 2) !== st.gstCode) warnings.push(`GSTIN state code ${req.requestedValue.slice(0, 2)} doesn't match the branch's state (${st.name}, ${st.gstCode}).`);
    }
    let payment: string | null = null;
    if (kind === "plan") {
      const paid = payments.filter((p) => p.requestId === req.id && (p.status === "confirmed" || p.status === "submitted"));
      const wanted = req.requestedValue as { planId?: string; cycle?: string } | null;
      payment = paid.length
        ? paid.map((p) => `${formatINR(p.amount / 100)} for ${p.planName} (${(CYCLE_LABELS[p.cycle] ?? p.cycle).toLowerCase()}) ${p.status === "confirmed" ? "confirmed" : "sent, not confirmed yet"}. Reference ${p.reference}.`).join(" ")
        : "No payment received for this request.";
      if (status === "pending" && paid.some((p) => p.planId !== wanted?.planId || p.cycle !== wanted?.cycle)) warnings.push("The garage paid for a different plan or billing cycle than it is asking for now. Settle the difference before approving.");
      if (status === "pending" && paid.some((p) => p.status === "submitted")) warnings.push("The payment isn't confirmed yet. Confirm it in Payments first: approving now treats the plan as unpaid, so a garage on trial keeps only its trial days.");
    }
    return {
      id: req.id,
      status: req.status,
      garage: { id: req.garageId, name: r.garageName, code: r.garageCode },
      branchName: r.branchName,
      type: def?.type ?? "Change",
      label: def?.label ?? req.field,
      requestedBy: r.requestedBy,
      createdAt: req.createdAt,
      reviewedBy: r.reviewedBy,
      reviewedAt: req.reviewedAt,
      reviewNote: req.reviewNote,
      file: r.fileName ? { name: r.fileName, size: r.fileSize ?? 0 } : null,
      current: formatValue(kind, now.value, lookups),
      requested: formatValue(kind, req.requestedValue, lookups),
      filed: formatValue(kind, req.currentValue, lookups),
      stale,
      targetMissing: status === "pending" && !now.exists,
      invalid: check && !check.ok ? check.message : null,
      warnings,
      payment,
    };
  });
  return { rows: cards, total: totalRow?.n ?? 0 };
}
