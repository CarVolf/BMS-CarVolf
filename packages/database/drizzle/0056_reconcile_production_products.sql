SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- Repair production additions skipped by a database previously migrated from the new repository.
DO $$ BEGIN
  IF to_regclass('public.garage_service_category_exclusion') IS NULL THEN
    CREATE TABLE "garage_service_category_exclusion" (
	"garage_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "garage_service_category_exclusion_garage_id_category_id_pk" PRIMARY KEY("garage_id","category_id")
);
    ALTER TABLE "garage_service_category_exclusion" ADD CONSTRAINT "garage_service_category_exclusion_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "garage_service_category_exclusion" ADD CONSTRAINT "garage_service_category_exclusion_category_id_service_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."service_category"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF to_regclass('public.directory_grant') IS NULL THEN
    CREATE TABLE "directory_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"admin_user_id" text,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text
);
    ALTER TABLE "directory_grant" ADD CONSTRAINT "directory_grant_admin_user_id_user_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "directory_grant_admin_open_idx" ON "directory_grant" USING btree ("admin_user_id","ended_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "estimate_line_part_idx" ON "estimate_line" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_order_line_part_idx" ON "purchase_order_line" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "invoice_line_part_idx" ON "invoice_line" USING btree ("part_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vehicle_registration_key_idx" ON "vehicle" USING btree ("registration_key") WHERE "vehicle"."deleted_at" is null;
--> statement-breakpoint
ALTER TABLE "work_order_line" ADD COLUMN IF NOT EXISTS "under_warranty" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "purchase_order" ALTER COLUMN "supplier_id" DROP NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "branch_product" (
	"garage_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"product_key" text NOT NULL,
	CONSTRAINT "branch_product_garage_id_branch_id_product_key_pk" PRIMARY KEY("garage_id","branch_id","product_key"),
	CONSTRAINT "branch_product_key_check" CHECK ("branch_product"."product_key" in ('garage', 'inventory'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "garage_product" (
	"garage_id" uuid NOT NULL,
	"product_key" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"reason" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "garage_product_garage_id_product_key_pk" PRIMARY KEY("garage_id","product_key"),
	CONSTRAINT "garage_product_key_check" CHECK ("garage_product"."product_key" in ('garage', 'inventory'))
);
--> statement-breakpoint
ALTER TABLE "branch" ADD COLUMN IF NOT EXISTS "inherit_products" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN IF NOT EXISTS "product_key" text DEFAULT 'garage' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.branch_product'::regclass AND conname = 'branch_product_garage_id_garage_id_fk') THEN
    ALTER TABLE "branch_product" ADD CONSTRAINT "branch_product_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "branch_garage_id_uq" ON "branch" USING btree ("garage_id","id");--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.branch_product'::regclass AND conname = 'branch_product_garage_id_branch_id_branch_garage_id_id_fk') THEN
    ALTER TABLE "branch_product" ADD CONSTRAINT "branch_product_garage_id_branch_id_branch_garage_id_id_fk" FOREIGN KEY ("garage_id","branch_id") REFERENCES "public"."branch"("garage_id","id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.garage_product'::regclass AND conname = 'garage_product_garage_id_garage_id_fk') THEN
    ALTER TABLE "garage_product" ADD CONSTRAINT "garage_product_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.garage_product'::regclass AND conname = 'garage_product_updated_by_user_id_fk') THEN
    ALTER TABLE "garage_product" ADD CONSTRAINT "garage_product_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.job'::regclass AND conname = 'job_product_key_check') THEN
    ALTER TABLE "job" ADD CONSTRAINT "job_product_key_check" CHECK ("job"."product_key" = 'garage');
  END IF;
END $$;
--> statement-breakpoint
INSERT INTO garage_product (garage_id, product_key)
SELECT g.id, p.key FROM garage g CROSS JOIN (VALUES ('garage'), ('inventory')) AS p(key)
ON CONFLICT (garage_id, product_key) DO NOTHING;
--> statement-breakpoint
-- Database defaults cover onboarding, approvals, demo/seed and older app versions alike.
CREATE OR REPLACE FUNCTION initialize_garage_products() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO garage_product (garage_id, product_key) VALUES (NEW.id, 'garage'), (NEW.id, 'inventory');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER initialize_garage_products AFTER INSERT ON garage
FOR EACH ROW EXECUTE FUNCTION initialize_garage_products();
--> statement-breakpoint
-- Serialize product changes with operational writes, including requests authorized before a change.
CREATE OR REPLACE FUNCTION require_operational_product() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE selected_branch uuid;
BEGIN
  PERFORM id FROM garage WHERE id = NEW.garage_id FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM garage_product WHERE garage_id = NEW.garage_id AND product_key = TG_ARGV[0] AND enabled) THEN
    RAISE EXCEPTION 'Product line is disabled' USING ERRCODE = '23514';
  END IF;
  selected_branch := (to_jsonb(NEW)->>'branch_id')::uuid;
  IF selected_branch IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM branch b WHERE b.id = selected_branch AND b.garage_id = NEW.garage_id
      AND (b.inherit_products OR EXISTS (SELECT 1 FROM branch_product bp WHERE bp.garage_id = b.garage_id AND bp.branch_id = b.id AND bp.product_key = TG_ARGV[0]))
  ) THEN
    RAISE EXCEPTION 'Product line is disabled for this branch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER job_product_access BEFORE INSERT OR UPDATE ON job
FOR EACH ROW EXECUTE FUNCTION require_operational_product('garage');
--> statement-breakpoint
CREATE OR REPLACE TRIGGER part_product_access BEFORE INSERT OR UPDATE ON part
FOR EACH ROW EXECUTE FUNCTION require_operational_product('inventory');
--> statement-breakpoint
CREATE OR REPLACE TRIGGER supplier_product_access BEFORE INSERT OR UPDATE ON supplier
FOR EACH ROW EXECUTE FUNCTION require_operational_product('inventory');
--> statement-breakpoint
CREATE OR REPLACE TRIGGER purchase_order_product_access BEFORE INSERT OR UPDATE ON purchase_order
FOR EACH ROW EXECUTE FUNCTION require_operational_product('inventory');
--> statement-breakpoint
CREATE OR REPLACE TRIGGER stock_movement_product_access BEFORE INSERT OR UPDATE ON stock_movement
FOR EACH ROW EXECUTE FUNCTION require_operational_product('inventory');
