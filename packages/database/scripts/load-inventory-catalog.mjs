#!/usr/bin/env node
/*
 * Loads a parts catalogue (default data/carvolf-parts-catalog.json) into the Inventory Master of
 * a LOCAL database. Usage, from apps/garage (reads DATABASE_URL from .env.local):
 *
 *   node ../../packages/database/scripts/load-inventory-catalog.mjs [catalog.json]
 *
 * - Refuses any host but localhost / 127.0.0.1 / ::1. Production data goes in through a reviewed
 *   migration (this catalogue: drizzle/0048, from inventory-catalog-sql.mjs), never this script.
 * - Safe to run twice: a part number already in the master is left as it is (Super Admin edits
 *   win) and fits are only added.
 * - Every non-universal item must resolve to at least one make/model and every listed fit must
 *   exist; otherwise nothing is written. A part is never saved without its vehicle link.
 * - With the default catalogue it also removes the 186 starter parts (data/starter-inventory.json),
 *   as drizzle/0049 does in production. Garage parts imported from them keep their own copy.
 */
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const defaultFile = fileURLToPath(new URL("../data/carvolf-parts-catalog.json", import.meta.url));
const file = resolve(process.argv[2] ?? defaultFile);
const { items } = JSON.parse(readFileSync(file, "utf8"));
const starterNumbers =
  file === defaultFile
    ? JSON.parse(readFileSync(fileURLToPath(new URL("../data/starter-inventory.json", import.meta.url)), "utf8")).items.map((i) => i.partNumber.toUpperCase())
    : [];

const envFile = resolve(process.cwd(), ".env.local");
const url = process.env.DATABASE_URL ?? (existsSync(envFile) ? readFileSync(envFile, "utf8").match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim() : undefined);
if (!url) throw new Error("DATABASE_URL is not set (run from apps/garage, which has .env.local).");
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  throw new Error(`Refusing to load into ${host}: this script is for a local database only.`);
}

const require = createRequire(resolve(process.cwd(), "package.json"));
const { Client } = require("pg");
const db = new Client({ connectionString: url });
await db.connect();

const paise = (rupees) => (rupees == null ? null : Math.round(rupees * 100));

try {
  const cats = new Map((await db.query(`select id, name from part_category_master`)).rows.map((r) => [r.name, r.id]));
  const brands = new Map((await db.query(`select id, name from part_brand_master`)).rows.map((r) => [r.name, r.id]));
  const models = new Map(
    (await db.query(`select vm.id, mk.name make, vm.name model from vehicle_model vm join vehicle_make mk on mk.id = vm.make_id`)).rows.map((r) => [
      `${r.make}|${r.model}`,
      r.id,
    ]),
  );

  const problems = [];
  for (const i of items) {
    if (!cats.has(i.category)) problems.push(`${i.partNumber}: unknown category "${i.category}"`);
    if (i.brand && !brands.has(i.brand)) problems.push(`${i.partNumber}: unknown brand "${i.brand}"`);
    if (!i.universal && !(i.fits ?? []).length) problems.push(`${i.partNumber}: not universal but has no make/model`);
    if (i.universal && (i.fits ?? []).length) problems.push(`${i.partNumber}: universal but lists fits`);
    for (const f of i.fits ?? []) if (!models.has(`${f.make}|${f.model}`)) problems.push(`${i.partNumber}: no vehicle model ${f.make} ${f.model}`);
  }
  if (problems.length) throw new Error(`Nothing written:\n  ${problems.join("\n  ")}`);

  await db.query("begin");
  let added = 0;
  let fitsAdded = 0;
  for (const i of items) {
    const ins = await db.query(
      `insert into inventory_master (id, part_number, name, type, category_id, brand_id, description, unit, hsn_code, tax_rate, mrp, selling_price, is_universal)
       values (gen_random_uuid(), $1, $2, $3::part_type, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict ((upper(part_number))) do nothing returning id`,
      [i.partNumber, i.name, i.type, cats.get(i.category), brands.get(i.brand) ?? null, i.description, i.unit, i.hsn, i.taxRate, paise(i.mrp), paise(i.sellingPrice), i.universal],
    );
    added += ins.rowCount;
    const id = ins.rows[0]?.id ?? (await db.query(`select id from inventory_master where upper(part_number) = upper($1)`, [i.partNumber])).rows[0].id;
    for (const f of i.fits ?? []) {
      const r = await db.query(`insert into inventory_master_fit (item_id, vehicle_model_id) values ($1, $2) on conflict do nothing`, [id, models.get(`${f.make}|${f.model}`)]);
      fitsAdded += r.rowCount;
    }
  }
  const removed = starterNumbers.length
    ? (await db.query(`delete from inventory_master where upper(part_number) = any($1::text[])`, [starterNumbers])).rowCount
    : 0;
  await db.query("commit");
  console.log(`Inventory Master: ${added} of ${items.length} items added, ${fitsAdded} model fits added, ${removed} starter parts removed (${host}).`);
} catch (e) {
  await db.query("rollback").catch(() => {});
  throw e;
} finally {
  await db.end();
}
