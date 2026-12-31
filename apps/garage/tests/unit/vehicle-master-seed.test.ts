import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { BODY_TYPES } from "@bms-carvolf/core/features/platform/masters/schemas";

type Make = { name: string; country: string; models: { name: string; body: string; variants: unknown[] }[] };
const root = path.resolve(import.meta.dirname, "../../../../packages");
const seed = JSON.parse(readFileSync(path.join(root, "core/src/server/db/seed/data/vehicle-master.json"), "utf8")) as Make[];
const drizzle = path.join(root, "database/drizzle");
const key = (make: string, model: string) => `${make} | ${model}`.toLowerCase();

describe("vehicle master seed", () => {
  it("has no repeated make or model and only known body types", () => {
    const makes = seed.map((m) => m.name.toLowerCase());
    expect(new Set(makes).size).toBe(makes.length);
    const models = seed.flatMap((m) => m.models.map((x) => key(m.name, x.name)));
    expect(new Set(models).size).toBe(models.length);
    for (const m of seed) for (const x of m.models) expect(BODY_TYPES, `${m.name} ${x.name}`).toContain(x.body.toLowerCase());
  });

  it("0061 brings an existing database up to the seed list without doubling or changing rows", async () => {
    const db = new PGlite();
    const run = (tag: string) => db.exec(readFileSync(path.join(drizzle, `${tag}.sql`), "utf8"));
    const journal = JSON.parse(readFileSync(path.join(drizzle, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    const at = journal.entries.findIndex((e) => e.tag.startsWith("0061_"));
    const count = async (table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]!.n;
    try {
      for (const e of journal.entries.slice(0, at)) await run(e.tag);
      const tag = journal.entries[at]!.tag;

      // A fresh database is left for the seed file.
      await run(tag);
      expect(await count("vehicle_make")).toBe(0);

      // The list as it was: only models that came with variants, plus one typed in by hand.
      for (const m of seed) {
        const old = m.models.filter((x) => x.variants.length);
        if (!old.length) continue;
        const id = randomUUID();
        await db.query("insert into vehicle_make (id, name, country) values ($1, $2, $3)", [id, m.name, m.country]);
        for (const x of old) await db.query("insert into vehicle_model (id, make_id, name, body_type) values ($1, $2, $3, $4)", [randomUUID(), id, x.name, x.body.toLowerCase()]);
        if (m.name === "Maruti Suzuki") await db.query("insert into vehicle_model (id, make_id, name) values ($1, $2, 'ALTO 800')", [randomUUID(), id]);
      }
      const before = (await db.query("select * from vehicle_model order by id")).rows as { id: string }[];

      await run(tag);
      await run(tag);
      // Later migrations may add models too; the seed always holds the full list.
      for (const e of journal.entries.slice(at + 1)) await run(e.tag);

      const rows = (await db.query<{ make: string; model: string; body: string | null; status: string }>(
        "select mk.name as make, vm.name as model, vm.body_type as body, vm.status from vehicle_model vm join vehicle_make mk on mk.id = vm.make_id",
      )).rows;
      expect(rows.map((r) => key(r.make, r.model)).sort()).toEqual(seed.flatMap((m) => m.models.map((x) => key(m.name, x.name))).sort());
      const bodies = new Map(seed.flatMap((m) => m.models.map((x) => [key(m.name, x.name), x.body.toLowerCase()])));
      for (const r of rows) {
        expect(r.status).toBe("active");
        if (r.model !== "ALTO 800") expect(r.body, `${r.make} ${r.model}`).toBe(bodies.get(key(r.make, r.model)));
      }
      const ids = new Set(before.map((r) => r.id));
      const after = ((await db.query("select * from vehicle_model order by id")).rows as { id: string }[]).filter((r) => ids.has(r.id));
      expect(after).toEqual(before);
    } finally {
      await db.close();
    }
  }, 30_000);

  it("0063 makes the Ebella and Tekton SUVs and leaves every other body type alone", async () => {
    const db = new PGlite();
    const run = (tag: string) => db.exec(readFileSync(path.join(drizzle, `${tag}.sql`), "utf8"));
    const journal = JSON.parse(readFileSync(path.join(drizzle, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    const at = journal.entries.findIndex((e) => e.tag.startsWith("0063_"));
    try {
      for (const e of journal.entries.slice(0, at)) await run(e.tag);
      const add = async (make: string, models: [string, string][]) => {
        const id = randomUUID();
        await db.query("insert into vehicle_make (id, name) values ($1, $2)", [id, make]);
        for (const [name, body] of models) await db.query("insert into vehicle_model (id, make_id, name, body_type) values ($1, $2, $3, $4)", [randomUUID(), id, name, body]);
      };
      await add("Toyota", [["Urban Cruiser Ebella", "sedan"], ["Camry", "sedan"], ["Hilux", "pickup"]]);
      // Already changed by hand in the console: kept.
      await add("Nissan", [["Tekton", "crossover"]]);
      const bodies = async () =>
        Object.fromEntries((await db.query<{ name: string; body_type: string }>("select name, body_type from vehicle_model")).rows.map((r) => [r.name, r.body_type]));

      await run(journal.entries[at]!.tag);
      expect(await bodies()).toEqual({ "Urban Cruiser Ebella": "suv", Camry: "sedan", Hilux: "pickup", Tekton: "crossover" });

      await db.query("update vehicle_model set body_type = 'pickup' where name = 'Tekton'");
      await run(journal.entries[at]!.tag);
      expect((await bodies()).Tekton).toBe("suv");
    } finally {
      await db.close();
    }
  }, 30_000);
});
