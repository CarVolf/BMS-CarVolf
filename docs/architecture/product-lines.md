# Garage and Inventory product foundation

The foundation release assigned Garage and Inventory Management to every existing business. Add Garage asks which lines a new one gets, both by default. Branches inherit both by default. Plans and module overrides still determine entitlement, workflow settings still narrow it, and role rights remain required. Product selection never grants a module.

## Ownership and compatibility

`packages/config/src/products.ts` explicitly classifies every module. Only Garage and Inventory are released. Each job carries the line it is for in `product_key`: one of `JOB_PRODUCT_KEYS`, Garage by default. `newJobProduct` (`packages/core/src/features/jobs/lines.ts`) picks it from the lines of the job's own branch, and a trigger checks the garage and that branch use it on every write.

Where a branch has two job lines, Check-In, Create Job Card and Create Estimate ask for the line, and Job Cards gets a Product Line column, filter and CSV column.

`garage_product` stores audited platform entitlements. `branch.inherit_products` distinguishes inheritance from an explicit empty selection in `branch_product`. The composite branch foreign key prevents cross-business assignments. Business product changes require a Super Admin. Branch narrowing requires the business Garage Admin and branch settings permission. Support mode cannot change it.

The API returns `products`, `branchProducts`, and the already narrowed `access.modules` from `/api/v1/me`. The existing BMS mobile access/menu code uses that module list and ignores unknown response fields. Console account responses include the business product list. Product changes refresh on subsequent requests.

## A branch without Inventory

Where the business has Inventory but a branch doesn't use it, the parts catalogue is still there to pick from. `resolveCatalogue` (`features/job-sheets/service.ts`) stores a picked part on a job card as an outside part, with its number in the name: billed the same, with no stock held and no purchase order. A counter sale there moves no stock. `branchUsesInventory` (`server/auth/products.ts`) decides. CarVolf-API follows the same rule in its own copy.

## Initial deactivation policy

For this foundation release, deactivation is blocked when the product has operational records, including history. Garage checks Garage jobs. Inventory checks parts, suppliers, stock and purchasing records; branch narrowing checks branch stock and purchasing records. This is intentionally stricter than only blocking open work. A later retirement workflow can provide historical read-only access before that restriction is relaxed.

Changes lock the business row. Operational insert/update triggers take a conflicting shared row lock and verify the product selection, preventing requests authorized before deactivation from inserting disabled work. New-business defaults are supplied by a database trigger, including seeds and older onboarding code. Add Garage then stores the Super Admin's choice over those defaults in the same transaction, before any starter data, and copies the starter parts only when Inventory is chosen.

## Detailing Studio

Built on the garage's own job cards, with three additions (migration 0060):

- **Price by car size.** `garage_service.size_prices` holds paise per size where it differs from the service's price. The size is `vehicle.car_size` once set on a job card; until then `suggestCarSize` (`features/services/car-size.ts`) takes it from the Vehicle Master's body type and make segment. It sets the price offered on job cards and estimates; lines already added keep theirs.
- **Condition photos.** Before and after photos are `work_order_inspection_point` rows with a `phase`, so upload, the Drive copy, the archive and backups already cover them.
- **Services.** Giving a business Detailing Studio also turns on Services (`job_services`), which is what a studio sells.

### Releasing Detailing Studio

It is built but held back: `ASSIGNABLE_PRODUCT_KEYS` leaves it out, so neither Add Garage nor the Product Lines tab can give it. To release it:

1. Deploy this app, whose build applies migrations 0059 and 0060.
2. Deploy CarVolf-API with its product line work (it writes each job's line and prices by car size). Never before step 1: it reads the new columns. The API that is live until then keeps working after step 1, writing every job as Garage.
3. Add `detailing` to `ASSIGNABLE_PRODUCT_KEYS` in both repositories and deploy.
4. Pilot with one studio. Check its plan includes job cards and estimates.

## Dashboard

`/overview` shows one view per line at the active branch (`overviewTabs` in `packages/core/src/features/overview/periods.ts`): the Garage view with Engineer Performance, Detailing beside it where the branch has both, and Inventory for people who can view it. With two job lines, each one's figures count only its own jobs and their invoices; an invoice without a job counts under Garage. A single line has no line tabs. A new line adds its tab there.

## Backups

Product and branch assignments are reference-only in `.cvg` files. Restore never changes live product access. Existing job rows restore with the new Garage default if an older backup lacks `product_key`. Restore remains atomic and will refuse a snapshot containing operational data for a currently disabled product. Re-enable that product through authorized controls before restoring those records.

## Deployment and rollback

1. Run checks in each repository and integration tests against an isolated database.
2. Apply migration 0056 once through BMS's migration owner. It backfills all businesses and adds both product defaults for future onboarding.
3. Deploy API and BMS with matching shared package changes. Keep both products enabled until both deployments are healthy and mobile compatibility is verified.
4. Pilot narrowing on an empty Inventory-only business and an empty branch. Verify modules, direct URLs, API denials, counter sales and backup restore.
5. Monitor access denials and business-flow errors before expanding the pilot.

Before rolling back application code, restore both product entitlements and branch inheritance through audited controls, or leave the product-aware API deployed. Old applications do not enforce product reads. Keep the additive tables and column; do not drop them as an application rollback step.

No production data migration or product toggle is performed merely by editing these repositories. Each repository stays on main and has its own commit/release.
