# Garage and Inventory product foundation

The foundation release assigned Garage and Inventory Management to every existing business. Add Garage asks which lines a new one gets, both by default. Branches inherit both by default. Plans and module overrides still determine entitlement, workflow settings still narrow it, and role rights remain required. Product selection never grants a module.

## Ownership and compatibility

`packages/config/src/products.ts` explicitly classifies every module. Only Garage and Inventory are released. Each job carries the line it is for in `product_key`: one of `JOB_PRODUCT_KEYS`, Garage by default. `newJobProduct` (`packages/core/src/features/jobs/lines.ts`) picks it from the lines of the job's own branch, and a trigger checks the garage and that branch use it on every write.

Detailing Studio is accepted by the database (migration 0059) but not released: it isn't in `PRODUCT_KEYS`, so no one can give it to a business. Before it is, CarVolf-API must take 0059's schema and `newJobProduct`, because today it writes every job as Garage, which a business with only Detailing Studio would have refused. Release also needs the module owners in `MODULE_PRODUCTS`, a line picker where a branch has two job lines, and `.max(2)` in `products/actions.ts` raised.

`garage_product` stores audited platform entitlements. `branch.inherit_products` distinguishes inheritance from an explicit empty selection in `branch_product`. The composite branch foreign key prevents cross-business assignments. Business product changes require a Super Admin. Branch narrowing requires the business Garage Admin and branch settings permission. Support mode cannot change it.

The API returns `products`, `branchProducts`, and the already narrowed `access.modules` from `/api/v1/me`. The existing BMS mobile access/menu code uses that module list and ignores unknown response fields. Console account responses include the business product list. Product changes refresh on subsequent requests.

## Initial deactivation policy

For this foundation release, deactivation is blocked when the product has operational records, including history. Garage checks Garage jobs. Inventory checks parts, suppliers, stock and purchasing records; branch narrowing checks branch stock and purchasing records. This is intentionally stricter than only blocking open work. A later retirement workflow can provide historical read-only access before that restriction is relaxed.

Changes lock the business row. Operational insert/update triggers take a conflicting shared row lock and verify the product selection, preventing requests authorized before deactivation from inserting disabled work. New-business defaults are supplied by a database trigger, including seeds and older onboarding code. Add Garage then stores the Super Admin's choice over those defaults in the same transaction, before any starter data, and copies the starter parts only when Inventory is chosen.

## Dashboard

`/overview` shows one view per line at the active branch (`overviewTabs` in `packages/core/src/features/overview/periods.ts`): the Garage view with Engineer Performance, and Inventory for people who can view it. A single line has no line tabs. A new line adds its tab there.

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
