import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("upgrades the live 0055 schema and backfills existing businesses and jobs without changing their data", async () => {
  const db = new PGlite();
  const folder = path.resolve(import.meta.dirname, "../../../../packages/database/drizzle");
  const journal = JSON.parse(readFileSync(path.join(folder, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
  try {
    for (const entry of journal.entries.slice(0, journal.entries.findIndex((e) => e.tag.startsWith("0056_")))) await db.exec(readFileSync(path.join(folder, `${entry.tag}.sql`), "utf8"));
    const g = "00000000-0000-7000-8000-000000000001";
    const b = "00000000-0000-7000-8000-000000000002";
    const c = "00000000-0000-7000-8000-000000000003";
    const v = "00000000-0000-7000-8000-000000000004";
    const j = "00000000-0000-7000-8000-000000000005";
    await db.query("insert into garage (id, code, name) values ($1, 'OLD', 'Existing business')", [g]);
    await db.query("insert into branch (id, garage_id, code, name) values ($1,$2,'MAIN','Main')", [b,g]);
    await db.query("insert into customer (id,garage_id,code,name,phone) values ($1,$2,'C1','Existing customer','+919800001234')", [c,g]);
    await db.query("insert into vehicle (id,garage_id,customer_id,make,model,registration_no,registration_key,qr_token) values ($1,$2,$3,'Test','Car','MH01AB1234','MH01AB1234','product-migration')", [v,g,c]);
    await db.query("insert into job (id,garage_id,branch_id,customer_id,vehicle_id,job_number) values ($1,$2,$3,$4,$5,'OLD_1')", [j,g,b,c,v]);
    const migration = journal.entries.find((e) => e.tag.startsWith("0056_"))!;
    await db.exec(readFileSync(path.join(folder, `${migration.tag}.sql`), "utf8"));
    expect((await db.query<{product_key:string}>("select product_key from garage_product where garage_id=$1 order by product_key", [g])).rows.map((r) => r.product_key)).toEqual(["garage", "inventory"]);
    expect((await db.query("select job_number, product_key from job where id=$1", [j])).rows).toEqual([{job_number:"OLD_1",product_key:"garage"}]);
    expect((await db.query("select inherit_products from branch where id=$1", [b])).rows).toEqual([{inherit_products:true}]);
    // 0059 lets a job name another line; existing jobs stay Garage and can still be changed.
    for (const entry of journal.entries.slice(journal.entries.indexOf(migration) + 1)) await db.exec(readFileSync(path.join(folder, `${entry.tag}.sql`), "utf8"));
    await db.query("update job set complaint = 'Brake noise' where id=$1", [j]);
    expect((await db.query("select product_key, complaint from job where id=$1", [j])).rows).toEqual([{product_key:"garage",complaint:"Brake noise"}]);
    expect((await db.query("select 1 from garage_product where product_key = 'detailing'")).rows).toEqual([]);
  } finally { await db.close(); }
}, 30_000);
