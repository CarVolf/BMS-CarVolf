import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import * as schema from "@bms-carvolf/database/schema";
import { previewDeleteAllIn, runDeleteAllIn } from "@bms-carvolf/core/features/platform/masters/delete-all";
import { DELETE_ALL_KINDS, type DeleteAllKind } from "@bms-carvolf/core/features/platform/masters/schemas";
import type { Tx } from "@bms-carvolf/core/server/db/types";

const url = process.env.TEST_DATABASE_URL;

/** Thrown to roll a transaction back: every case runs the real deletes, then undoes them. */
class Rollback extends Error {}

const count = async (tx: Tx, table: string, where = sql``) =>
  Number((await tx.execute<{ n: string }>(sql`select count(*) as n from ${sql.raw(`"${table}"`)} ${where}`)).rows[0]!.n);

/** Tables each "Delete All" must leave empty; protected rows are counted separately. */
const EMPTIES: Record<DeleteAllKind, string[]> = {
  services: ["service_master", "service_category"],
  facilities: ["facility_master"],
  makes: ["vehicle_make", "vehicle_model", "vehicle_variant"],
  models: ["vehicle_model", "vehicle_variant"],
  variants: ["vehicle_variant"],
  fuel: [],
  transmission: [],
  segment: [],
  states: ["city"],
  cities: ["city"],
  partCategories: ["part_category_master"],
  partBrands: ["part_brand_master"],
  inventory: ["inventory_master"],
};

describe.skipIf(!url)("master Delete All (integration, rolled back)", () => {
  const pool = new Pool({ connectionString: url, max: 2 });
  const db = drizzle(pool, { schema, casing: "snake_case" });

  async function inRollback(fn: (tx: Tx) => Promise<void>) {
    await expect(
      db.transaction(async (tx) => {
        await fn(tx as unknown as Tx);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  }

  it.each(DELETE_ALL_KINDS)("%s: deletes what the preview said and leaves nothing to delete", async (kind) => {
    await inRollback(async (tx) => {
      // One row of our own, so the delete always has something to do.
      if (kind === "services") {
        const [c] = await tx.insert(schema.serviceCategory).values({ name: "ZZ Delete All" }).returning({ id: schema.serviceCategory.id });
        await tx.insert(schema.serviceMaster).values({ name: "ZZ Delete All", categoryId: c!.id, defaultPrice: 50000, defaultMinutes: 30 } as never);
      }
      if (kind === "partBrands") await tx.insert(schema.partBrandMaster).values({ name: "ZZ Delete All" } as never);
      const before = await previewDeleteAllIn(tx, kind);
      const r = await runDeleteAllIn(tx, kind);
      expect(r.deleted).toEqual(before.deletes);
      expect(r.kept).toEqual(before.keeps);
      for (const t of EMPTIES[kind]) expect(await count(tx, t), t).toBe(0);
      if (kind === "states") {
        expect(await count(tx, "state")).toBe(await count(tx, "state", sql`where exists (select 1 from invoice i where i.place_of_supply_state_id = state.id)`));
      }
      const after = await previewDeleteAllIn(tx, kind);
      expect(after.deletes).toEqual([]);
      expect(after.keeps).toEqual(before.keeps);
    });
  });

  it("facilities: removes the master's names from branch facility lists and keeps the rest", async () => {
    await inRollback(async (tx) => {
      await tx.insert(schema.facilityMaster).values({ name: "ZZ Wheel Alignment" } as never);
      const [g] = await tx.insert(schema.garage).values({ code: "ZZDELALL", name: "ZZ Delete All Garage" }).returning({ id: schema.garage.id });
      const [b] = await tx
        .insert(schema.branch)
        .values({ garageId: g!.id, name: "ZZ Branch", code: "ZZB", details: { facilities: ["ZZ Wheel Alignment", "ZZ Own Facility"] } } as never)
        .returning({ id: schema.branch.id });
      await runDeleteAllIn(tx, "facilities");
      const row = (await tx.execute<{ f: string[] }>(sql`select details->'facilities' as f from branch where id = ${b!.id}`)).rows[0]!;
      expect(row.f).toEqual(["ZZ Own Facility"]);
    });
  });
});
