-- Supplier Bills (supplier_bills) is a new module of the Inventory Management line. Every plan with
-- Inventory gets it, and so does a garage where a Super Admin forced Inventory on; forced off counts too.
-- Garage Admins and Inventory Managers get the rights new garages start with (role-templates.ts).
-- Other roles see no supplier amounts until the garage gives them the right.
INSERT INTO "plan_module" ("plan_id", "module_key")
SELECT "plan_id", 'supplier_bills' FROM "plan_module" WHERE "module_key" = 'inventory'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "garage_module_override" ("garage_id", "module_key", "enabled", "reason", "updated_by")
SELECT "garage_id", 'supplier_bills', "enabled", 'Same as Inventory when Supplier Bills was added', "updated_by"
FROM "garage_module_override" WHERE "module_key" = 'inventory'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "role" SET "permissions" = "permissions" || '{"supplier_bills":["view","create","edit","delete","export","settings"]}'::jsonb, "updated_at" = now()
WHERE "key" = 'garage_admin' AND "is_system" = true AND NOT "permissions" ? 'supplier_bills';
--> statement-breakpoint
UPDATE "role" SET "permissions" = "permissions" || '{"supplier_bills":["view","create","edit","export","delete"]}'::jsonb, "updated_at" = now()
WHERE "key" = 'inventory_manager' AND "is_system" = true AND NOT "permissions" ? 'supplier_bills';
