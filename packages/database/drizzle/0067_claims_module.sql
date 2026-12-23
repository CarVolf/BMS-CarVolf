-- Insurance Claims (claims) is a new module of the Body Shop line. Every plan with both Estimates and
-- Inventory gets it. No business sees it until Body Shop is released and CarVolf switches that line on.
-- Garage Admins get the rights new garages start with (role-templates.ts); General Managers don't. The
-- Insurance Coordinator role isn't added here: a business gets it when Body Shop is switched on.
INSERT INTO "plan_module" ("plan_id", "module_key")
SELECT e."plan_id", 'claims' FROM "plan_module" e
JOIN "plan_module" i ON i."plan_id" = e."plan_id" AND i."module_key" = 'inventory'
WHERE e."module_key" = 'estimates'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "role" SET "permissions" = "permissions" || '{"claims":["view","create","edit","delete","export","settings"]}'::jsonb, "updated_at" = now()
WHERE "key" = 'garage_admin' AND "is_system" = true AND NOT "permissions" ? 'claims';
