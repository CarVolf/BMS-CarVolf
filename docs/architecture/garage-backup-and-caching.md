# Garage app: caching and garage backups

Status: approved 9 Dec 2026 with the decisions at the end of this file.

Facts this rests on:

- Vercel team `xcarvolf` is on the Hobby plan. Cron jobs run at most once a day, a function runs for at most 300 s, and a request or response body is capped at 4.5 MB.
- Neon production is on the Free plan with compute capped at 0.25 CU. Its size is unknown, because production reads were refused from this session (see "Measuring").
- Every garage page reads the session inside `<Suspense>`, so garage data is always read at request time, never in the static shell.
- Photos (inspection points, logos, covers) are public Vercel Blob URLs. Production uploads are refused today because `BLOB_READ_WRITE_TOKEN` is missing.

## Part 1: caching

### What caching can and cannot buy here

The session DAL (`src/server/auth/session.ts`) already loads identity, garage, branches and access in one database round trip. That is the hot path, and it is already lean.

`'use cache'` stores results in memory. The docs say runtime entries "typically don't persist across requests" on serverless. Vercel Fluid reuses warm instances, so some hits will land, but the expected gain is fewer queries on a warm instance plus client prefetch reuse. It is not a large drop in latency.

`'use cache: remote'` is shared across instances. It only helps if Vercel supplies a remote cache handler for it. The bundled Next docs don't say whether it does, so that has to be checked on a production deploy before relying on it.

The biggest real latency on Neon Free is the compute waking from scale-to-zero after 5 minutes idle. Caching does not fix that.

### What is cached (built)

Readers live in `apps/garage/src/server/reference-cache.ts`. Tags and lifetimes are in `src/server/cache-tags.ts`.

| Reader | Data | Used by | Tags | Life |
| --- | --- | --- | --- | --- |
| `cachedSettingValue(garageId, key)` | Document terms and alerts (`garage_setting`) | estimates, invoices, letterheads and print views, customer emails, Settings | `garage:<id>:settings` | garage |
| `cachedTaxRates(garageId)` | Tax rates | Settings | `garage:<id>:tax` | garage |
| `cachedBays(garageId, branchId)` | Bays at a branch | job card edit options, branch detail | `garage:<id>:bays` | garage |
| `cachedRoles(garageId)` | Roles with permissions | staff add/edit sheet | `garage:<id>:roles` | garage |
| `cachedServiceCatalogue(garageId, branchId)` | Garage service catalogue | estimate and invoice line pickers, job card edit options | `garage:<id>:services` | console |
| `cachedOwnPartCatalog(garageId)` | The garage's own part categories and brands | part form | `garage:<id>:part-catalog` | console |

Every entry also carries the umbrella tag `garage:<id>`.

Lifetimes are shorter than the "hours" profile on purpose:

- **garage:** `{ stale: 60, revalidate: 600, expire: 3600 }`, for data the garage edits only on the web.
- **console:** `{ stale: 60, revalidate: 60, expire: 300 }`, for data written where the garage web app can't clear its cache: the garage's own part lists (console) and services (also edited from the phone app, through CarVolf-API).

Writes made in the garage web app clear their tag straight away. The lifetimes only bound how long a write from the console (support mode, platform masters) or CarVolf-API (services) takes to show there.

Rules for every cached reader:

- It takes primitives only: `garageId` first, then a branch id where the query filters by branch. It never takes `ctx` or `tx`. The guard (`requireModule` or `assertCan`) runs outside it, and the query still filters by the garage, so a branch id from another garage returns nothing.
- Reads inside a business transaction never use the cache. `getDocumentSettings(garageId, tx)`, `allocateNumber`, stock and invoice writes read through `tx`, so a write never acts on stale data.

### Left uncached, and why

- **Workflow steps and numbering prefixes.** Only CarVolf changes them, from the console. The session and `allocateNumber` read them fresh, and a cached copy on Settings would disagree with both.
- **Attendance setting.** It holds the QR token, which must always be read fresh.
- **Plan modules and overrides (`workflowStepsInPlan`).** These are written by the console, and Settings is their only reader.
- **Operational data:** lists, stock levels, invoices, payments and the overview figures. A stale stock count or balance due is a correctness bug, not a speed trade-off.
- **Shared part masters.** These are platform data, outside the garage key.

### Invalidation

- Server actions call `updateGarageTags(garageId, area)` after commit, so the person who saved sees the change straight away:
  - tax rates and document, alert and workflow settings (`features/settings/actions.ts`)
  - bays (`features/branches/actions.ts`)
  - roles (`features/staff/role-actions.ts`)
  - the console's service reset (`features/platform/masters/service-actions.ts`)
- The support erase (`features/platform/support/erase-actions.ts`) clears the whole garage.
- Route handlers and crons would call `expireGarageTags`, because `updateTag` works only in server actions. No route handler writes a cached table today, and none calls `updateTag`.
- `tests/guardrails/cache-invalidation.test.ts` fails when a file writes a cached table (a Drizzle insert, update or delete, raw SQL, or `writeSetting`) without clearing a tag, unless the file is allow-listed with a reason. The same test checks that every reader takes `garageId` first, has `"use cache"`, and is tagged by the garage.
- **Gap: console writes.** The console is a separate deployment of the same code, so its writes clear only its own cache. In the garage app, data the console changes shows after the lifetime above. The existing `master:*` tags have the same gap.

### Measuring

Production was not measured: production reads were refused from this session.

Locally, `tests/integration/reference-cache.test.ts` counts the queries each page loader sends through the app's pool. It runs each loader 20 times on PGlite, first with every cached reader missing (what each render did before) and then with every reader hitting. Vitest doesn't run Next's `"use cache"`, so a hit is simulated with an in-memory memo keyed by the same arguments. The results on 9 Dec 2026:

| Page loader | Queries, miss → hit | Mean ms, miss → hit |
| --- | --- | --- |
| Settings (`getSettingsData`) | 11 → 8 | 11.5 → 5.3 |
| Job card edit options (before 31 Dec 2026; now bays and engineers only) | 6 → 4 | 6.4 → 3.2 |
| Estimate line catalogue | 6 → 5 | 6.1 → 4.4 |
| Staff add/edit sheet | 3 → 2 | 1.3 → 0.7 |
| Branch detail | 3 → 2 | 3.5 → 2.9 |

How to read the timings:

- PGlite runs one query at a time, so it overstates the gain. On Neon the loaders' queries run in parallel over a pool of 5, so a render costs about its slowest query plus one round trip. Removing one query of several often barely moves latency.
- The real wins are less load on the 0.25 CU compute and fewer pool slots in use.
- In-memory entries survive only on a warm Vercel instance.
- After release, compare these pages in the Vercel or Sentry traces before adding more caching.

## Part 2: garage backups

### What a backup holds

Every table that carries `garage_id`, plus the child tables that have none: estimate, invoice, work order, PO and QC lines; inspection items; payment allocations; staff branch links; part compatibility. Child tables are exported through their parent.

A registry (`src/server/backup/tables.ts`) classifies every table as **backed up**, **platform-controlled** or **excluded**. A guardrail test fails when a new table with `garage_id` is not classified, so a schema change can't silently fall out of backups.

| Class | Tables | Restored? |
| --- | --- | --- |
| Backed up (`restore`) | customers, vehicles, jobs and every service document, invoices, payments, parts, stock, suppliers, POs, settings (except the backup schedule itself), tax rates, services, bays, attendance, holidays, leave, RWR, attachment metadata, document sequences | Yes |
| For the record (`reference`) | the garage row, branches, staff, roles, staff branch links, activity log | Backed up, never written back |
| Platform-controlled (`skip`) | subscription, add-ons, module overrides, change requests, support grants | Never. A garage must not restore its way back to an old plan or trial |
| Runtime and sign-in (`skip`) | notifications, outbox, push deliveries, API idempotency keys, security events, users, sessions, devices, rate limits, customer app accounts and registrations, the backup tables | No |

Branches are kept rather than restored: staff branch assignments and access depend on them. A backup whose records point at a branch that has since been hard-deleted is refused with a message (branches are archived, not deleted, so this should not happen).

### Format and versioning

New encrypted backups use `.cvg`. The Garage restore dialog also accepts legacy `.cvbak` files. Local uploads are limited to 3 MiB. Use the server or connected Drive for larger backups. Restore checks the encryption key, garage and schema before replacing records. Photos sync separately to Drive.

A backup is one file, `carvolf-<garage code>-<yyyy-mm-dd-hhmmssSSS>.cvg`:

```
"CVG01\n", 4-byte wrapped key length, wrapped key, 4-byte encrypted manifest length
manifest (AES-256-GCM encrypted JSON, also authenticated with the payload)
  format: 1
  schema: last migration tag from packages/database/drizzle/meta/_journal.json
  garageId, garageCode, garageName, createdAt, createdBy, kind (manual | scheduled | pre_restore)
  tables: { name: { rows, columns } }
  encryption: key id, wrapped data key, iv, tag
payload: AES-256-GCM( gzip( lines of "<table>\t<row JSON>" ) )
```

Older CVBAK files have a readable manifest authenticated with the encrypted rows. New files hide the manifest as well. The file name still shows the garage code and time.

Rows are written by Postgres (`row_to_json(r)::jsonb::text`) and read back by Postgres (`json_populate_recordset`), so money, quantities and timestamps never pass through JavaScript numbers. Changing a single byte of the manifest or the payload makes the file fail to open.

How it survives schema migrations:

- Rows are keyed by column name, never by position.
- On restore, columns the current schema no longer has are dropped. New columns take their defaults, or an upgrade step for that format version fills them.
- A backup from a newer schema than the running app is refused.
- Restored columns are the ones both the backup and the current table have (`columns` in the manifest). A future migration that adds a NOT NULL column without a default needs an upgrade step for older backups; none exists yet because format 1 is the first.

### Encryption and tokens

- A new env var, `BACKUP_ENCRYPTION_KEY` (32 bytes, base64), is set by a person with `infrastructure/scripts/set-backup-secrets.sh` on `garage-carvolf` and `api-carvolf`, with the same value on both. The script makes the key once, copies it to the clipboard for the password manager without showing it, and never replaces a key that is already set. It also asks for the Google OAuth client. It is not `BETTER_AUTH_SECRET`, so rotating sign-in secrets never makes backups unreadable.
- Each backup gets a random data key. The data key is wrapped with `BACKUP_ENCRYPTION_KEY`, and the key id is recorded, so the key can be rotated without re-encrypting old files.
- Google refresh tokens are stored AES-256-GCM encrypted under the same key in a new table, `garage_backup_connection`. Access tokens are never stored.
- **Cost of this choice:** if `BACKUP_ENCRYPTION_KEY` is lost, every backup becomes unreadable. It has to be kept in the team's password manager as well as in Vercel.
- Backups are readable only through CarVolf. The Settings → Backups page offers no plain copy of the data (the Excel "Full Copy" was removed on 21 Dec 2026).

### Google Drive

- OAuth with the `drive.file` scope only. The app sees only files it created, never the rest of the owner's Drive.
- Backups go to a folder named `CarVolf Backups – <garage name>`.
- Configure the same `BACKUP_ENCRYPTION_KEY`, `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` on Garage and API-CarVolf. Keep development and production secrets separate. Store the keys in the deployment secret manager. Without OAuth credentials, the owner can still download encrypted backups.
- You create the Google Cloud project and OAuth client, with redirect URI `https://<garage domain>/api/backup/google/callback`, and publish the consent screen as "In production". While it stays in Testing mode, Google expires refresh tokens after 7 days, which would silently break weekly backups.
- In Garage, open Settings → Backups → Connect Google Drive and sign in as the garage owner. Choose Back Up Now and verify the file under Show Backups in Drive.
- Disconnecting revokes the token at Google and deletes the row.

### Where backups are kept

Each backup is stored as one row in a new table, `garage_backup` (bytea, encrypted), and uploaded to Drive when Drive is connected. Since 21 Dec 2026 the last 3 manual or scheduled backups are kept everywhere: on CarVolf, in the garage's Drive folder and in the This Computer folder (`KEEP_BACKUPS` in `features/backup/constants.ts`). Each new backup replaces the oldest. The newest pre-restore safety backup is kept besides these, so a restore can always be undone. In Drive the older files go to the owner's Drive trash (recoverable for 30 days), judged by what is in the folder at the time, so files the owner moved or deleted are left alone; only files the app tagged as backups are touched, never the Photos folder. Trimming Drive is best effort and never fails a backup. Before 21 Dec 2026 Drive kept every backup. Blob is not used, because production uploads are refused.

A Garage Admin can delete any backup from Settings → Backups. Deleting one from the backups list removes CarVolf's copy and moves its Drive copy to the Drive trash; deleting one from the Drive list moves only that file to the Drive trash. Both are logged. A file already saved in the This Computer folder stays: it belongs to the garage.

### Scheduling

- The garage chooses Manual, Daily or Every 7 days (`garage_setting` key `backup`).
- Hobby allows one run a day per cron, so a single daily cron, `/api/cron/garage-backups` at 02:30 IST, picks the garages that are due (last backup + interval ≤ now).
- It works in batches, like `photo-archive`. Each garage is one unit of work, and it stops before 250 s, leaving the rest for the next run.
- A failure is recorded on the garage's backup status and shown on the Backups page. It does not page anyone.
- "Back Up Now" runs the same code from a server action, rate-limited to 1 per 10 minutes per garage.

### Restore (replace, with a safety backup)

1. Select a server or Google Drive backup, or upload a local .cvg or .cvbak file up to 3 MiB. CarVolf checks the file during preview and checks it again when the owner confirms the restore.
2. Preview: the backup's date, row counts per table, and what changed since. In particular, any invoices issued after the backup was taken.
3. Confirm: the Garage Admin re-enters their password (5 tries per 15 minutes), then types the garage code. A two-step code is not asked for yet.
4. A pre-restore safety backup of the current data is taken first.
5. Everything below runs in one transaction. The backed-up tables are locked in `share row exclusive` mode. Postgres locks whole tables, not one garage's rows, so writes from every garage wait for those seconds while reads carry on. Then the garage's rows are deleted in reverse foreign-key order and inserted in forward order, in batches.
6. `document_sequence` takes `max(backup value, current value)` for each series, so no invoice or job number is ever issued twice.
7. `stock_level` and `stock_movement` are loaded together as one snapshot, as a documented exception to the `stock.ts` rule. A check inside the transaction confirms that movement totals equal levels before commit.
8. Staff, roles, branches and user links are not replaced. A restored record's optional link to something outside the backup that no longer exists (a removed user, a deleted master) is cleared; a record the database would have deleted with it (cascade) is left out and counted in the result. Nobody removed since the backup gets access back.
9. The garage row itself is never written: not its profile, logo or cover, and never deleted.
10. Every inserted row is forced into the restoring garage: `garage_id` is replaced, and child rows are inserted only under this garage's parents, whatever the file says. A file from another garage is refused before anything starts.
11. One activity log entry (`restore`, with the backup's id and counts) and a security event (`garage_restored`) are written in the same transaction. The cache tag `garage:<id>` is cleared.
12. Undo means restoring the safety backup the same way. If anything fails, the transaction rolls back and nothing changes; the log records only the Postgres error code and table, never row values.

Why not merge: ids are UUIDv7 and many rows will have been edited since the backup. A merge has to decide, row by row, between the backup and the live version, across invoices, payments and stock that must stay consistent with each other. A wrong pick corrupts balances without any error.

### Size and time

- Neon at 0.25 CU reads and writes a few thousand rows per second. A garage with about 50,000 rows backs up in a few seconds and restores in well under a minute. A restore that would pass 250 s is refused with a message, rather than half-run. The real numbers come from local runs on scaled-up seed data.
- Production size is unknown. You can check it in the Neon SQL editor with: `select relname, n_live_tup from pg_stat_user_tables order by n_live_tup desc limit 15;`
- Measured locally on PGlite (`tests/integration/garage-backup-seeded.test.ts`, opt-in with `BACKUP_SEED_CHECK=1`): the demo garage (187 records) backs up in 55 ms and restores in 70 ms; the demo garage scaled to 48,188 records (20,000 customers and vehicles, 4,000 invoices with lines) makes a 2.2 MB file, backs up in 0.65 s and restores in 6.7 s, and comes back identical. Neon at 0.25 CU has not been measured.
- Restore and Back Up Now run as server actions of the Settings page (`maxDuration = 300`); the restore transaction sets `statement_timeout = 240s` so it stops and rolls back rather than being cut off.

### Who can do what (RBAC)

Backups are a tab in Settings and use the Settings module's existing rights, so the Garage Admin role every garage already has gets them without a data migration, and no other template role does. (A new `backup` module would have needed every stored Garage Admin role updated.)

| Action | Right | Garage Admin | Other template roles | CarVolf support mode |
| --- | --- | --- | --- | --- |
| See backups, status, schedule | Settings S | Yes | No | Yes (read only) |
| Back Up Now, change schedule, connect or disconnect Drive | Settings S | Yes | No | No |
| Download a backup file | Settings X | Yes | No | No |
| Restore, Put Back Missing Photos, delete a backup | Settings D, plus password and typed garage code for a restore | Yes | No | No |

A custom role given Settings S, X or D in Settings → Roles gets the same. `docs/security/rbac-permission-matrix.md` records this rule.

### Tests

- `tests/integration/garage-backup.test.ts`: a backup taken and restored comes back exactly (money and 3-decimal quantities included); garage B is untouched; numbers never go backwards; the schedule setting is kept; a removed user's link is cleared; the safety backup undoes a restore; another garage's file, a tampered file or manifest, and a newer-format file are refused; a backup whose stock doesn't add up rolls back with nothing changed.
- `tests/integration/garage-backup-drive.test.ts` (Google faked at the fetch layer): the backup and photos go to Drive encrypted, only new photos are copied next time, a missing photo is put back, a revoked token keeps the backup on CarVolf and records the error, only the last 3 backups stay on CarVolf and in Drive (older Drive files trashed, photos untouched), deleting a backup removes it from both and is logged, another garage's backup and support mode are refused, and only a tagged backup in the garage's folder can be deleted from Drive, the cron picks only garages that are due, and the OAuth state rejects tampering and expiry.
- `tests/integration/garage-backup-seeded.test.ts` (opt-in): every garage in a seeded database round-trips exactly.
- `tests/guardrails/backup-tables.test.ts`: every table is classified, child tables sit under a backed-up parent, restore order follows foreign keys, and no table outside a restore can block its deletes.

### Not done yet

- Vercel Hobby's limit on the number of cron jobs per project has to be confirmed; this adds a second one.
- `'use cache: remote'` and Neon timings have to be checked on a production deploy.
- Two-step code at restore, and restoring from an uploaded file.

## Decisions (9 Dec 2026)

1. Restore replaces the garage's data, after an automatic safety backup.
2. Photo files are copied to Drive as well as the data (see "Photos" below).
3. The encryption key is held on the server (`BACKUP_ENCRYPTION_KEY`).
4. Invoices issued after the backup point are listed in the preview; restoring needs the typed garage code.

### Photos

Photo files (inspection points, garage logo and cover, staff photos) are copied into a `photos` folder inside the garage's Drive backup folder, encrypted like the data. The copy is incremental: a table, `garage_backup_file`, records which photo URL is already in Drive (by SHA-256 of the URL), so each run uploads only new photos. The daily cron copies in batches and carries on the next day when it runs out of time. A garage with thousands of photos can take a few runs to catch up the first time.

On restore, records keep their photo links. A photo whose link no longer works is uploaded back to storage from the Drive copy, when storage is set up. Today production uploads are refused, so the restore reports those photos as not restored, and they can be restored again later from the Backups page.

Without Drive connected, photos are not copied: the server keeps data backups only.
