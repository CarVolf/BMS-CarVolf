SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "branch_product" DROP CONSTRAINT "branch_product_key_check";--> statement-breakpoint
ALTER TABLE "garage_product" DROP CONSTRAINT "garage_product_key_check";--> statement-breakpoint
ALTER TABLE "job" DROP CONSTRAINT "job_product_key_check";--> statement-breakpoint
ALTER TABLE "branch_product" ADD CONSTRAINT "branch_product_key_check" CHECK ("branch_product"."product_key" in ('garage', 'inventory', 'detailing'));--> statement-breakpoint
ALTER TABLE "garage_product" ADD CONSTRAINT "garage_product_key_check" CHECK ("garage_product"."product_key" in ('garage', 'inventory', 'detailing'));--> statement-breakpoint
ALTER TABLE "job" ADD CONSTRAINT "job_product_key_check" CHECK ("job"."product_key" in ('garage', 'detailing'));
--> statement-breakpoint
-- A job is checked against its own line; the other tables still name theirs in the trigger.
CREATE OR REPLACE FUNCTION require_operational_product() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  selected_branch uuid;
  line text := coalesce(TG_ARGV[0], to_jsonb(NEW)->>'product_key');
BEGIN
  PERFORM id FROM garage WHERE id = NEW.garage_id FOR SHARE;
  IF NOT EXISTS (SELECT 1 FROM garage_product WHERE garage_id = NEW.garage_id AND product_key = line AND enabled) THEN
    RAISE EXCEPTION 'Product line is disabled' USING ERRCODE = '23514';
  END IF;
  selected_branch := (to_jsonb(NEW)->>'branch_id')::uuid;
  IF selected_branch IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM branch b WHERE b.id = selected_branch AND b.garage_id = NEW.garage_id
      AND (b.inherit_products OR EXISTS (SELECT 1 FROM branch_product bp WHERE bp.garage_id = b.garage_id AND bp.branch_id = b.id AND bp.product_key = line))
  ) THEN
    RAISE EXCEPTION 'Product line is disabled for this branch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER job_product_access BEFORE INSERT OR UPDATE ON job
FOR EACH ROW EXECUTE FUNCTION require_operational_product();
