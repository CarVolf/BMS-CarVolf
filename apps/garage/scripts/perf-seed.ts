/**
 * Synthetic volume for the performance pass. Builds three garages with two years of history
 * (one large: 20k customers, 25k vehicles, 60k jobs over three branches) plus a long tail of
 * small "shell" garages for the platform console. Rows are generated inside Postgres with
 * generate_series, bypassing the app services: it's test data, but invariants are kept plausible
 * (one current estimate per job, paid <= total, gap-free looking numbers, sequences past the max).
 *
 * Never point this at a database you care about. It refuses to run unless PERF_DATABASE_URL is
 * set, and refuses the dev database port (6006) and the URL in DATABASE_URL.
 *
 *   PERF_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5435/postgres \
 *     npx tsx scripts/perf-seed.ts            # after db:migrate + db:seed (masters, plans) on that URL
 *
 * Scale with PERF_SCALE (default 1 = the sizes above; 0.1 for a quick run). PERF_DRY_RUN=true
 * rolls each garage back (to check the SQL quickly).
 */
import { Client } from "pg";
import { ROLE_TEMPLATES } from "@bms-carvolf/config/role-templates";

const url = process.env.PERF_DATABASE_URL;
if (!url) throw new Error("Set PERF_DATABASE_URL to a scratch database.");
if (new URL(url).port === "6006" || url === process.env.DATABASE_URL) {
  throw new Error("Refusing to seed the development database. Point PERF_DATABASE_URL at a scratch database.");
}
const SCALE = Number(process.env.PERF_SCALE ?? "1");

type GarageSpec = { code: string; name: string; branches: number; customers: number; vehicles: number; jobs: number; parts: number; technicians: number };

// Vehicle counts must not be multiples of 7 (job → vehicle uses n*7 mod V to spread visits).
const GARAGES: GarageSpec[] = [
  { code: "PERF01", name: "Perf Motors (large)", branches: 3, customers: 20_000, vehicles: 25_001, jobs: 60_000, parts: 600, technicians: 12 },
  { code: "PERF02", name: "Perf Auto Care (medium)", branches: 2, customers: 5_000, vehicles: 6_001, jobs: 12_000, parts: 300, technicians: 6 },
  { code: "PERF03", name: "Perf Garage (small)", branches: 1, customers: 1_000, vehicles: 1_201, jobs: 2_500, parts: 150, technicians: 3 },
].map((g) => ({
  ...g,
  customers: Math.max(50, Math.round(g.customers * SCALE)),
  vehicles: Math.max(61, Math.round(g.vehicles * SCALE)) | 1,
  jobs: Math.max(100, Math.round(g.jobs * SCALE)),
}));
const SHELL_GARAGES = 150;

const db = new Client({ connectionString: url });

async function run(label: string, sql: string, params: unknown[] = []) {
  const t = Date.now();
  const res = await db.query(sql, params);
  // Fresh rows have no statistics; analyse each filled table so later joins get sane plans.
  const target = /^\s*insert into "?(\w+)"?/i.exec(sql)?.[1];
  if (target) await db.query(`analyze "${target}"`);
  if (label) console.log(`  ${label.padEnd(28)} ${String(res.rowCount ?? "").padStart(8)} rows  ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return res;
}

const FIRST = ["Aarav", "Vivaan", "Aditya", "Vihaan", "Arjun", "Sai", "Reyansh", "Ayaan", "Krishna", "Ishaan", "Rohan", "Kabir", "Ananya", "Diya", "Saanvi", "Aadhya", "Pari", "Anika", "Navya", "Myra", "Priya", "Neha", "Pooja", "Rahul", "Amit", "Sunil", "Vikram", "Manish", "Deepak", "Rajesh", "Sanjay", "Kavita", "Meera", "Suresh", "Ramesh", "Nikhil", "Gaurav", "Harsh", "Tanvi", "Ritu"];
const LAST = ["Sharma", "Verma", "Gupta", "Singh", "Kumar", "Patel", "Shah", "Mehta", "Jain", "Agarwal", "Reddy", "Nair", "Iyer", "Rao", "Das", "Bose", "Chopra", "Kapoor", "Malhotra", "Joshi", "Kulkarni", "Desai", "Pillai", "Menon", "Saxena", "Mishra", "Pandey", "Yadav", "Chauhan", "Rathore"];
const arr = (xs: string[]) => `array[${xs.map((x) => `'${x}'`).join(",")}]`;

/** Temp tables have no statistics until analysed; without this the planner picks nested loops over 60k rows. */
async function prep(table: string, col: string) {
  await db.query(`create index on ${table} (${col})`);
  await db.query(`analyze ${table}`);
}

async function seedGarage(spec: GarageSpec, planCode: string) {
  const { code, branches: B, customers: C, vehicles: V, jobs: J, parts: P } = spec;
  console.log(`\n${code}: ${C} customers, ${V} vehicles, ${J} jobs, ${B} branches`);
  const existing = await db.query("select id from garage where code = $1", [code]);
  if (existing.rowCount) {
    console.log("  already seeded, skipping");
    return;
  }

  const [{ id: g }] = (
    await run("garage", `insert into garage (id, code, name, legal_name, status, requires_approval, approved_at, gstin, phone, email, created_at)
      values (uuidv7(), $1, $2, $2 || ' Pvt Ltd', 'active', false, now() - interval '2 years', '08ABCDE1234F1Z0', '+919829000000', lower($1) || '@perf.example.test', now() - interval '2 years') returning id`, [code, spec.name])
  ).rows;

  const rj = (await db.query("select s.id state_id, c.id city_id from state s join city c on c.state_id = s.id where s.code = 'RJ' limit 1")).rows[0];
  await run("branches", `insert into branch (id, garage_id, code, name, is_primary, state_id, city_id, gstin, created_at)
    select uuidv7(), $1, 'B' || i, 'Branch ' || i, i = 1, $2, $3, '08ABCDE1234F1Z0', now() - interval '2 years' from generate_series(1, ${B}) i`, [g, rj.state_id, rj.city_id]);
  await run("subscription", `insert into garage_subscription (garage_id, plan_id, cycle, status, current_period_start, current_period_end)
    select $1, id, 'yearly', 'active', now() - interval '30 days', now() + interval '335 days' from plan where code = $2`, [g, planCode]);
  await db.query(`create temp table tb on commit drop as select row_number() over (order by code) - 1 as idx, id from branch where garage_id = $1`, [g]);
  await prep("tb", "idx");

  // Roles from the real templates, then staff (with logins) per role.
  for (const t of ROLE_TEMPLATES) {
    await db.query("insert into role (garage_id, key, name, description, is_system, permissions) values ($1, $2, $3, $4, true, $5)", [g, t.key, t.name, t.description, JSON.stringify(t.permissions)]);
  }
  const team: [string, number][] = [["garage_admin", 1], ["manager", 1], ["cco", 2 * B], ["technician", spec.technicians], ["bodyshop_technician", B], ["inventory_manager", B]];
  let emp = 0;
  for (const [key, n] of team) {
    for (let i = 0; i < n; i++) {
      emp++;
      const userId = `perf-${code.toLowerCase()}-${key}-${i}`;
      await db.query("insert into \"user\" (id, name, email, email_verified) values ($1, $2, $3, true)", [userId, `${key} ${i}`, `${userId}@perf.example.test`]);
      const st = await db.query(
        `insert into staff (id, garage_id, user_id, role_id, employee_code, name, email, designation, joining_date)
         select uuidv7(), $1, $2, r.id, $3, $4, $5, r.name, '2024-01-01' from role r where r.garage_id = $1 and r.key = $6 returning id`,
        [g, userId, `EMP-${String(emp).padStart(4, "0")}`, `${FIRST[emp % FIRST.length]} ${LAST[emp % LAST.length]}`, `${userId}@perf.example.test`, key],
      );
      if (key !== "garage_admin") {
        await db.query("insert into staff_branch (staff_id, branch_id, is_home) select $1, id, true from tb where idx = $2", [st.rows[0].id, i % B]);
      }
    }
  }
  await db.query(`create temp table tech on commit drop as select row_number() over (order by s.employee_code) - 1 as idx, s.id from staff s join role r on r.id = s.role_id where s.garage_id = $1 and r.key = 'technician'`, [g]);
  await prep("tech", "idx");
  await db.query(`create temp table adv on commit drop as select row_number() over (order by s.employee_code) - 1 as idx, s.id from staff s join role r on r.id = s.role_id where s.garage_id = $1 and r.key = 'cco'`, [g]);
  await prep("adv", "idx");
  await run("bays", `insert into bay (garage_id, branch_id, name, sort_order) select $1, tb.id, 'Bay ' || i, i from tb, generate_series(1, 6) i`, [g]);
  await run("garage services", `insert into garage_service (garage_id, name, category, sac_code, price, minutes)
    select $1, m.name, c.name, m.sac_code, m.default_price, m.default_minutes from service_master m join service_category c on c.id = m.category_id`, [g]);
  await db.query(`create temp table tsvc on commit drop as select row_number() over (order by id) - 1 as idx, id, name, price from garage_service where garage_id = $1`, [g]);
  await prep("tsvc", "idx");
  const S = (await db.query("select count(*)::int n from tsvc")).rows[0].n as number;

  // Parts catalogue and stock per branch (some at or below reorder level).
  await run("parts", `insert into part (id, garage_id, part_number, name, type, category, brand, unit, hsn_code, purchase_price, selling_price, mrp, reorder_level)
    select uuidv7(), $1, 'PN-' || lpad(i::text, 5, '0'), (array['Brake pad set','Oil filter','Air filter','Spark plug','Engine oil 5W-30','Coolant','Wiper blade','Battery','Clutch plate','Headlamp bulb'])[1 + i % 10] || ' ' || i,
      case when i % 7 = 0 then 'consumable'::part_type else 'part'::part_type end, (array['Brakes','Filters','Electrical','Lubricants','Engine'])[1 + i % 5], (array['Bosch','Mahle','NGK','Castrol','Exide'])[1 + i % 5],
      case when i % 7 = 0 then 'litre' else 'nos' end, '8708', 20000 + (i * 137) % 400000, 30000 + (i * 137) % 600000, 35000 + (i * 137) % 700000, (2 + i % 8)::numeric
    from generate_series(1, ${P}) i`, [g]);
  await db.query(`create temp table tp on commit drop as select row_number() over (order by part_number) - 1 as idx, id, name, selling_price from part where garage_id = $1`, [g]);
  await prep("tp", "idx");
  await run("stock levels", `insert into stock_level (garage_id, part_id, branch_id, on_hand, reserved, rack)
    select $1, tp.id, tb.id, ((tp.idx * 31 + tb.idx * 7) % 40)::numeric, 0, 'R' || (tp.idx % 20) from tp, tb`, [g]);
  await run("suppliers", `insert into supplier (garage_id, name, type, phone, payment_terms_days) select $1, 'Supplier ' || i, 'distributor', '+9198' || lpad(i::text, 8, '0'), 30 from generate_series(1, 20) i`, [g]);

  // Customers: created across the two years, 1% archived.
  await db.query(`create temp table tc on commit drop as select n, uuidv7() as id from generate_series(1, ${C}) n`);
  await prep("tc", "n");
  await run("customers", `insert into customer (id, garage_id, code, type, name, phone, email, city_id, state_id, preferred_channel, created_at, updated_at, deleted_at)
    select tc.id, $1, 'CU-' || lpad(n::text, 6, '0'), case when n % 50 = 0 then 'business'::customer_type when n % 97 = 0 then 'fleet'::customer_type else 'individual'::customer_type end,
      (${arr(FIRST)})[1 + n % ${FIRST.length}] || ' ' || (${arr(LAST)})[1 + (n / ${FIRST.length}) % ${LAST.length}],
      '+919' || lpad(((n * 7919) % 1000000000)::text, 9, '0'), case when n % 3 = 0 then 'c' || n || '@mail.example.test' end, $2, $3, 'whatsapp',
      now() - interval '730 days' * (1 - n::float / ${C}), now() - interval '730 days' * (1 - n::float / ${C}), case when n % 100 = 0 then now() - interval '10 days' end
    from tc`, [g, rj.city_id, rj.state_id]);

  // Vehicles: vehicle n belongs to customer ((n-1) mod C)+1, so the first V-C customers have two.
  await db.query(`create temp table tvar on commit drop as select row_number() over (order by v.id) - 1 as idx, v.id, mk.name make, md.name model, v.name variant
    from vehicle_variant v join vehicle_model md on md.id = v.model_id join vehicle_make mk on mk.id = md.make_id`);
  await prep("tvar", "idx");
  const VAR = (await db.query("select count(*)::int n from tvar")).rows[0].n as number;
  await db.query(`create temp table tv on commit drop as select n, uuidv7() as id, ((n - 1) % ${C}) + 1 as cust_n from generate_series(1, ${V}) n`);
  await prep("tv", "n");
  await run("vehicles", `insert into vehicle (id, garage_id, customer_id, variant_id, make, model, variant, registration_no, registration_key, year, fuel, odometer_km, insurance_expiry, puc_expiry, qr_token, created_at, updated_at, deleted_at)
    select tv.id, $1, tc.id, tvar.id, tvar.make, tvar.model, tvar.variant,
      'RJ-' || lpad((10 + tv.n % 40)::text, 2, '0') || '-' || chr(65 + (tv.n / 10000) % 26) || chr(65 + (tv.n / 260000) % 26) || '-' || lpad((tv.n % 10000)::text, 4, '0'),
      'RJ' || lpad((10 + tv.n % 40)::text, 2, '0') || chr(65 + (tv.n / 10000) % 26) || chr(65 + (tv.n / 260000) % 26) || lpad((tv.n % 10000)::text, 4, '0'),
      2012 + tv.n % 14, 'petrol', 5000 + (tv.n * 13) % 150000, (current_date + ((tv.n % 400) - 30))::date, (current_date + ((tv.n % 200) - 20))::date,
      md5($2 || tv.n), now() - interval '730 days' * (1 - tv.n::float / ${V}), now() - interval '730 days' * (1 - tv.n::float / ${V}), case when tv.n % 150 = 0 then now() - interval '5 days' end
    from tv join tc on tc.n = tv.cust_n join tvar on tvar.idx = tv.n % ${VAR}`, [g, code]);

  // Jobs. Job n: checked in at an increasing time over two years; the newest 0.6% are open across
  // the workshop stages, the rest closed (85% delivered, 8% RWR, 2% cancelled, rest delivered).
  const OPEN = Math.max(30, Math.round(J * 0.006));
  const OPEN_STAGES = ["checked_in", "inspection", "estimate", "in_service", "in_service", "quality_check", "ready_for_delivery"];
  await db.query(`create temp table tj on commit drop as
    select n, uuidv7() as id, ((n * 7) % ${V}) + 1 as veh_n,
      case when n % 10 < 5 then 0 when n % 10 < 8 then 1 else 2 end % ${B} as br,
      now() - interval '730 days' * (1 - n::float / ${J}) - (n % 17) * interval '3 minutes' as at,
      (case when n > ${J - OPEN} then (${arr(OPEN_STAGES)})[1 + n % ${OPEN_STAGES.length}]
            when (n * 7919) % 100 < 85 then 'delivered' when (n * 7919) % 100 < 93 then 'rwr' when (n * 7919) % 100 < 95 then 'cancelled' else 'delivered' end)::job_stage as stage
    from generate_series(1, ${J}) n`);
  await prep("tj", "n");
  await run("jobs", `insert into job (id, garage_id, branch_id, job_number, customer_id, vehicle_id, source, stage, complaint, odometer_in, advisor_staff_id, checked_in_at, closed_at, created_at, updated_at)
    select tj.id, $1, tb.id, $2 || '_' || lpad(tj.n::text, 5, '0'), tc.id, tv.id, (array['walk_in','appointment','pick_up','tow_in'])[1 + tj.n % 4]::job_source, tj.stage,
      (array['General service','Brake noise','AC not cooling','Engine check light','Clutch hard','Battery weak'])[1 + tj.n % 6], 10000 + tj.n % 90000,
      adv.id, tj.at, case when tj.stage in ('delivered','rwr','cancelled') then tj.at + interval '1 day' end, tj.at, tj.at
    from tj join tb on tb.idx = tj.br join tv on tv.n = tj.veh_n join tc on tc.n = tv.cust_n join adv on adv.idx = tj.n % (select count(*) from adv)`, [g, code]);

  await run("job events", `insert into job_event (garage_id, job_id, type, message, created_at)
    select $1, tj.id, (array['checked_in','stage_changed','note','stage_changed'])[k], 'Event ' || k, tj.at + k * interval '2 hours' from tj, generate_series(1, 4) k`, [g]);

  // Inspections for 70% of jobs past check-in.
  await run("inspections", `insert into inspection (id, garage_id, job_id, number, status, inspector_staff_id, completed_at, created_at, updated_at)
    select uuidv7(), $1, tj.id, 'INS-' || lpad(tj.n::text, 6, '0'), case when tj.stage = 'inspection' then 'draft'::inspection_status else 'completed'::inspection_status end,
      tech.id, case when tj.stage <> 'inspection' then tj.at + interval '1 hour' end, tj.at + interval '30 minutes', tj.at + interval '1 hour'
    from tj join tech on tech.idx = tj.n % (select count(*) from tech) where tj.stage <> 'checked_in' and tj.n % 10 < 7`, [g]);
  await run("inspection items", `insert into inspection_item (inspection_id, section, component, result, sort_order)
    select i.id, (array['exterior','brakes','tyres_wheels','engine_fluids'])[k], 'Item ' || k, (array['ok','ok','attention','issue'])[1 + (k + length(i.number)) % 4]::inspection_result, k
    from inspection i, generate_series(1, 4) k where i.garage_id = $1`, [g]);

  // Estimates: one current estimate per job that reached the estimate stage.
  await db.query(`create temp table te on commit drop as select tj.n, uuidv7() as id, tj.id as job_id, tj.at, tj.stage,
      (case when tj.stage = 'rwr' then 'rejected' when tj.stage = 'estimate' then (case when tj.n % 3 = 0 then 'draft' else 'sent' end) else 'approved' end)::estimate_status as status,
      150000 + (tj.n * 7907) % 3850000 as total
    from tj where tj.stage not in ('checked_in','inspection','cancelled')`);
  await prep("te", "n");
  await run("estimates", `insert into estimate (id, garage_id, job_id, number, status, subtotal, tax_total, total, sent_at, decided_at, rejection_reason, created_at, updated_at)
    select te.id, $1, te.job_id, 'EST-' || lpad(te.n::text, 6, '0'), te.status, te.total * 100 / 118, te.total - te.total * 100 / 118, te.total,
      case when te.status <> 'draft' then te.at + interval '3 hours' end, case when te.status in ('approved','rejected') then te.at + interval '5 hours' end,
      case when te.status = 'rejected' then (array['cost_too_high','repair_elsewhere','diagnosis_only','parts_unavailable','time_too_long','other'])[1 + te.n % 6]::rwr_reason end,
      te.at + interval '2 hours', te.at + interval '5 hours'
    from te`, [g]);
  await run("estimate lines", `insert into estimate_line (estimate_id, kind, garage_service_id, part_id, description, quantity, unit_price, tax_rate, taxable_amount, tax_amount, total, sort_order)
    select te.id, (array['service','part','part','labour'])[k]::line_kind, case when k = 1 then tsvc.id end, case when k in (2, 3) then tp.id end,
      coalesce(case when k = 1 then tsvc.name end, case when k in (2,3) then tp.name end, 'Labour'), '1', te.total / 4 * 100 / 118, 1800, te.total / 4 * 100 / 118, te.total / 4 - te.total / 4 * 100 / 118, te.total / 4, k
    from te cross join generate_series(1, 4) k join tsvc on tsvc.idx = (te.n + k) % ${S} join tp on tp.idx = (te.n * 3 + k) % ${P}`);

  // Job sheets for approved work.
  await db.query(`create temp table tw on commit drop as select tj.n, uuidv7() as id, tj.id as job_id, tj.at, tj.br,
      (case tj.stage when 'delivered' then 'delivered' when 'ready_for_delivery' then 'completed' when 'quality_check' then 'awaiting_qc'
        else (array['received','in_progress','awaiting_parts','paused'])[1 + tj.n % 4] end)::work_order_status as status, te.id as est_id, te.total
    from tj join te on te.n = tj.n where tj.stage in ('in_service','quality_check','ready_for_delivery','delivered')`);
  await prep("tw", "n");
  await run("job sheets", `insert into work_order (id, garage_id, job_id, number, source, source_estimate_id, status, bay_id, engineer_staff_id, started_at, expected_delivery_at, completed_at, is_locked, estimated_total, created_at, updated_at)
    select tw.id, $1, tw.job_id, 'WO-' || lpad(tw.n::text, 6, '0'), 'estimate', tw.est_id, tw.status, null, tech.id,
      case when tw.status <> 'received' then tw.at + interval '6 hours' end, tw.at + interval '1 day',
      case when tw.status in ('completed','delivered') then tw.at + interval '20 hours' end, tw.status in ('completed','delivered'), tw.total, tw.at + interval '5 hours', tw.at + interval '20 hours'
    from tw join tech on tech.idx = tw.n % (select count(*) from tech)`, [g]);
  await run("job sheet tasks", `insert into work_order_task (work_order_id, title, status, sort_order)
    select tw.id, 'Task ' || k, case when tw.status in ('completed','delivered') then 'done'::task_status else 'pending'::task_status end, k from tw, generate_series(1, 3) k`);
  await run("job sheet lines", `insert into work_order_line (work_order_id, kind, garage_service_id, part_id, description, quantity, unit_price, tax_rate, taxable_amount, tax_amount, total, sort_order, availability, reserved_quantity)
    select tw.id, (array['service','part','part','labour'])[k]::line_kind, case when k = 1 then tsvc.id end, case when k in (2, 3) then tp.id end,
      coalesce(case when k = 1 then tsvc.name end, case when k in (2,3) then tp.name end, 'Labour'), '1', tw.total / 4 * 100 / 118, 1800, tw.total / 4 * 100 / 118, tw.total / 4 - tw.total / 4 * 100 / 118, tw.total / 4, k,
      case when k in (2, 3) then (case when tw.status in ('completed','delivered') then 'issued' when tw.status = 'awaiting_parts' then 'pending' else 'reserved' end)::part_availability end,
      case when k in (2, 3) and tw.status not in ('completed','delivered','awaiting_parts') then 1 else 0 end
    from tw cross join generate_series(1, 4) k join tsvc on tsvc.idx = (tw.n + k) % ${S} join tp on tp.idx = (tw.n * 3 + k) % ${P}`);
  await run("work completed events", `insert into job_event (garage_id, job_id, type, message, data, created_at)
    select $1, tw.job_id, 'work_completed', 'Work completed', jsonb_build_object('workOrderId', tw.id::text), tw.at + interval '18 hours' from tw where tw.status in ('completed','delivered')`, [g]);

  await run("ready events", `insert into job_event (garage_id, job_id, type, message, data, created_at)
    select $1, tw.job_id, 'stage_changed', 'Ready for delivery', jsonb_build_object('from', 'quality_check', 'to', 'ready_for_delivery'), tw.at + interval '19 hours 45 minutes'
    from tw where tw.status in ('completed','delivered')`, [g]);

  // QC: one pass per finished sheet; every tenth failed first.
  await run("qc checks", `insert into qc_check (garage_id, work_order_id, attempt, result, score, inspector_staff_id, checked_at)
    select $1, tw.id, a, (case when a = 1 and tw.n % 10 = 0 then 'fail' else 'pass' end)::qc_result, case when a = 1 and tw.n % 10 = 0 then 60 else 95 end, tech.id, tw.at + interval '19 hours' + a * interval '20 minutes'
    from tw join tech on tech.idx = (tw.n + 1) % (select count(*) from tech) cross join generate_series(1, 2) a
    where tw.status in ('completed','delivered') and (a = 1 or tw.n % 10 = 0)`, [g]);

  // Delivery and gate passes.
  await run("deliveries", `insert into delivery (id, garage_id, job_id, status, checklist, delivered_at, created_at, updated_at)
    select uuidv7(), $1, tj.id, case when tj.stage = 'delivered' then 'delivered'::delivery_status else 'ready'::delivery_status end, '{}'::jsonb,
      case when tj.stage = 'delivered' then tj.at + interval '1 day' end, tj.at + interval '20 hours', tj.at + interval '1 day'
    from tj where tj.stage in ('delivered','ready_for_delivery')`, [g]);
  await run("gate passes", `insert into gate_pass (garage_id, delivery_id, number, receiver_name, receiver_phone, id_proof_type, scan_token, otp_hash, otp_expires_at, verified_at, verified_method, created_at, updated_at)
    select $1, d.id, 'GP-' || substr(j.job_number, length($2) + 2), 'Receiver', '+919800000000', 'driving_licence', md5('gp' || d.id::text), md5('otp'), d.delivered_at, d.delivered_at, 'scan', d.delivered_at, d.delivered_at
    from delivery d join job j on j.id = d.job_id where d.garage_id = $1 and d.status = 'delivered'`, [g, code]);

  // RWR cases.
  await run("rwr cases", `insert into rwr_case (garage_id, job_id, stage, reason, follow_up_status, handed_back_at, created_at, updated_at)
    select $1, tj.id, 'estimate', (array['cost_too_high','repair_elsewhere','diagnosis_only','parts_unavailable','time_too_long','other'])[1 + tj.n % 6]::rwr_reason,
      (array['not_contacted','will_return','not_interested','returned'])[1 + tj.n % 4]::follow_up_status, tj.at + interval '1 day', tj.at + interval '6 hours', tj.at + interval '1 day'
    from tj where tj.stage = 'rwr'`, [g]);

  // Invoices for delivered jobs and half the ready ones, plus counter sales. Payment mix: mostly
  // paid; every 25th unpaid and every 25th+1 partial; every 200th left unpaid for ageing.
  await db.query(`create temp table ti on commit drop as
    select tj.n, uuidv7() as id, tj.id as job_id, tj.br, tj.at + interval '20 hours' as issued_at, coalesce(tw.total, 150000 + (tj.n * 7907) % 3850000) as total, tj.veh_n,
      case when tj.n % 100 = 0 then 'void' else 'issued' end::invoice_status as status,
      case when tj.n % 200 = 0 or tj.n % 25 = 0 then 'unpaid' when tj.n % 25 = 1 then 'partial' else 'paid' end::payment_status as pay
    from tj left join tw on tw.n = tj.n where tj.stage = 'delivered' or (tj.stage = 'ready_for_delivery' and tj.n % 2 = 0)
    union all
    select ${J} + k, uuidv7(), null, k % ${B}, now() - interval '730 days' * (1 - k::float / ${Math.round(J / 20)}), 50000 + (k * 7907) % 500000, ((k * 11) % ${V}) + 1, 'issued', 'paid'
    from generate_series(1, ${Math.round(J / 20)}) k`);
  await prep("ti", "n");
  await run("invoices", `insert into invoice (id, garage_id, branch_id, job_id, customer_id, vehicle_id, number, kind, status, payment_status, financial_year, customer_name, place_of_supply_state_id,
      subtotal, taxable_amount, cgst, sgst, total, amount_paid, due_date, issued_at, voided_at, created_at, updated_at)
    select ti.id, $1, tb.id, ti.job_id, tc.id, tv.id, 'INV-' || lpad(ti.n::text, 6, '0'), 'tax_invoice', ti.status, ti.pay,
      case when extract(month from ti.issued_at) >= 4 then extract(year from ti.issued_at)::int || '-' || lpad(((extract(year from ti.issued_at)::int + 1) % 100)::text, 2, '0')
           else (extract(year from ti.issued_at)::int - 1) || '-' || lpad((extract(year from ti.issued_at)::int % 100)::text, 2, '0') end,
      cu.name, $2, ti.total * 100 / 118, ti.total * 100 / 118, (ti.total - ti.total * 100 / 118) / 2, (ti.total - ti.total * 100 / 118) - (ti.total - ti.total * 100 / 118) / 2, ti.total,
      case ti.pay when 'paid' then ti.total when 'partial' then ti.total / 2 else 0 end, (ti.issued_at + interval '15 days')::date, ti.issued_at,
      case when ti.status = 'void' then ti.issued_at + interval '1 hour' end, ti.issued_at, ti.issued_at
    from ti join tb on tb.idx = ti.br join tv on tv.n = ti.veh_n join tc on tc.n = tv.cust_n join customer cu on cu.id = tc.id`, [g, rj.state_id]);
  await run("invoice lines", `insert into invoice_line (invoice_id, kind, part_id, description, quantity, unit_price, taxable_amount, tax_rate, cgst, sgst, total, sort_order)
    select ti.id, (array['service','part','part','labour'])[k]::line_kind, case when k in (2, 3) then tp.id end, 'Line ' || k, '1', ti.total / 4 * 100 / 118, ti.total / 4 * 100 / 118, 1800,
      (ti.total / 4 - ti.total / 4 * 100 / 118) / 2, (ti.total / 4 - ti.total / 4 * 100 / 118) / 2, ti.total / 4, k
    from ti cross join generate_series(1, 4) k join tp on tp.idx = (ti.n * 5 + k) % ${P}`);
  await run("payments", `insert into payment (id, garage_id, branch_id, customer_id, receipt_number, method, amount, status, received_at, created_at, updated_at)
    select ti.id, i.garage_id, i.branch_id, i.customer_id, 'RCT-' || lpad(ti.n::text, 6, '0'), (array['upi','cash','card','bank_transfer'])[1 + ti.n % 4]::payment_method, i.amount_paid, 'received',
      ti.issued_at + interval '2 hours', ti.issued_at + interval '2 hours', ti.issued_at + interval '2 hours'
    from ti join invoice i on i.id = ti.id where ti.status = 'issued' and i.amount_paid > 0`);
  // payment.id reuses the invoice id above, which keeps the allocation join trivial.
  await run("payment allocations", `insert into payment_allocation (payment_id, invoice_id, amount, created_at) select p.id, p.id, p.amount, p.received_at from payment p where p.garage_id = $1`, [g]);

  // Stock ledger: opening per part/branch, purchase receipts, and parts issued on finished sheets.
  await run("stock: opening", `insert into stock_movement (garage_id, branch_id, part_id, quantity, reason, unit_cost, created_at)
    select $1, tb.id, tp.id, 50, 'opening', 20000, now() - interval '730 days' from tp, tb`, [g]);
  await run("stock: receipts", `insert into stock_movement (garage_id, branch_id, part_id, quantity, reason, unit_cost, ref_type, created_at)
    select $1, tb.id, tp.id, 20, 'purchase_receipt', 20000, 'purchase_order_line', now() - interval '730 days' + k * interval '30 days' from tp, tb, generate_series(1, 23) k where (tp.idx + k) % 3 = 0`, [g]);
  await run("stock: issued", `insert into stock_movement (garage_id, branch_id, part_id, quantity, reason, ref_type, ref_id, created_at)
    select $1, tb.id, l.part_id, -1, 'used_in_service', 'work_order_line', l.id, tw.at + interval '10 hours'
    from tw join tb on tb.idx = tw.br join work_order_line l on l.work_order_id = tw.id where l.part_id is not null and tw.status in ('completed','delivered')`, [g]);

  // Feed and audit trail.
  await run("notifications", `insert into notification (garage_id, user_id, type, severity, title, entity_type, entity_id, read_at, created_at)
    select $1, s.user_id, (array['vehicle_checked_in','sent_to_qc','invoice_raised','payment_received'])[1 + tj.n % 4], 'info', 'Job ' || tj.n, 'job', tj.id,
      case when tj.n < ${J - 40} then tj.at + interval '1 hour' end, tj.at
    from tj join staff s on s.garage_id = $1 and s.user_id is not null and ((hashtext(s.id::text) & 2147483647) + tj.n) % 4 = 0`, [g]);
  await run("activity log", `insert into activity_log (garage_id, actor_id, actor_label, action, entity_type, entity_id, summary, created_at)
    select $1, null, 'Advisor', (array['create','update'])[k], 'job', tj.id::text, 'Job ' || tj.n || ' ' || (array['created','updated'])[k], tj.at + k * interval '1 hour' from tj, generate_series(1, 2) k`, [g]);

  // Counters past the generated numbers so real allocations wouldn't collide.
  await run("sequences", `insert into document_sequence (garage_id, kind, period, next_value) values
    ($1, 'job', '', ${J + 1}), ($1, 'customer', '', ${C + 1}), ($1, 'inspection', '', ${J + 1}), ($1, 'estimate', '', ${J + 1}), ($1, 'work_order', '', ${J + 1}),
    ($1, 'invoice', '', ${J + Math.round(J / 20) + 1}), ($1, 'receipt', '', ${J + Math.round(J / 20) + 1}), ($1, 'gate_pass', '', ${J + 1}), ($1, 'employee', '', ${emp + 1})`, [g]);
}

async function seedShells() {
  const done = await db.query("select count(*)::int n from garage where code like 'SHELL%'");
  if (done.rows[0].n > 0) return;
  console.log(`\nShell garages: ${SHELL_GARAGES}`);
  await run("garages", `insert into garage (code, name, status, created_at) select 'SHELL' || lpad(i::text, 4, '0'), 'Shell Garage ' || i,
    (array['pending','trial','active','active','inactive'])[1 + i % 5]::garage_status, now() - i * interval '3 days' from generate_series(1, ${SHELL_GARAGES}) i`);
  await run("branches", `insert into branch (garage_id, code, name, is_primary) select id, 'B1', 'Main', true from garage where code like 'SHELL%'`);
  await run("subscriptions", `insert into garage_subscription (garage_id, plan_id, status, current_period_start, current_period_end)
    select g.id, (select id from plan where code = 'professional'), 'active', now() - interval '10 days', now() + interval '20 days' from garage g where g.code like 'SHELL%'`);
}

/** uuid primary keys are generated in the app; give them a database default while seeding only. */
async function idDefaults(on: boolean) {
  const cols = await db.query(`select table_name from information_schema.columns
    where table_schema = 'public' and column_name = 'id' and data_type = 'uuid' and (column_default is null or column_default = 'uuidv7()')`);
  for (const { table_name } of cols.rows) {
    await db.query(`alter table "${table_name}" alter column id ${on ? "set default uuidv7()" : "drop default"}`);
  }
}

async function main() {
  await db.connect();
  const t = Date.now();
  await idDefaults(true);
  const plans = ["business", "professional", "professional"];
  for (const [i, spec] of GARAGES.entries()) {
    await db.query("begin");
    try {
      await seedGarage(spec, plans[i]!);
      await db.query(process.env.PERF_DRY_RUN === "true" ? "rollback" : "commit");
    } catch (err) {
      await db.query("rollback");
      throw err;
    }
  }
  if (process.env.PERF_DRY_RUN !== "true") await seedShells();
  await idDefaults(false);
  console.log("\nanalyze");
  await db.query("analyze");
  console.log(`Done in ${((Date.now() - t) / 1000).toFixed(0)}s`);
  await db.end();
}

main().catch(async (err) => {
  console.error(err);
  await idDefaults(false).catch(() => {});
  await db.end().catch(() => {});
  process.exit(1);
});
