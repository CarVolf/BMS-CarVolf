import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { insurer, insurerOffice, state } from "@bms-carvolf/database/schema";
import { db } from "../../../server/db";
import { requirePlatform } from "../../../server/auth/session";
import type { INSURER_KINDS } from "./schemas";

export type InsurerRow = {
  id: string;
  name: string;
  kind: (typeof INSURER_KINDS)[number];
  isActive: boolean;
  offices: { id: string; stateName: string; gstin: string; address: string | null }[];
  /** Claims, invoices and payments of any garage that name it: it can't be deleted then. */
  used: number;
};

// Outer column written in full (see CLAUDE.md on correlated subqueries).
const usage = sql<number>`(
  (select count(*) from insurance_claim c where c.insurer_id = "insurer"."id" or c.tpa_id = "insurer"."id")
  + (select count(*) from invoice i where i.insurer_id = "insurer"."id")
  + (select count(*) from payment p where p.insurer_id = "insurer"."id")
)::int`;

/** Master DB → Insurers: every insurer and TPA with its GST registrations. */
export async function listInsurers(): Promise<InsurerRow[]> {
  await requirePlatform("insurers");
  const [rows, offices] = await Promise.all([
    // tenant-scope: CarVolf's shared list; counts garages' records without reading them.
    db.select({ id: insurer.id, name: insurer.name, kind: insurer.kind, isActive: insurer.isActive, used: usage }).from(insurer).orderBy(asc(insurer.name)),
    db
      .select({ id: insurerOffice.id, insurerId: insurerOffice.insurerId, stateName: state.name, gstin: insurerOffice.gstin, address: insurerOffice.address })
      .from(insurerOffice)
      .innerJoin(state, eq(state.id, insurerOffice.stateId))
      .orderBy(asc(state.name)),
  ]);
  return rows.map((r) => ({ ...r, kind: r.kind as InsurerRow["kind"], offices: offices.flatMap((o) => (o.insurerId === r.id ? [{ id: o.id, stateName: o.stateName, gstin: o.gstin, address: o.address }] : [])) }));
}
