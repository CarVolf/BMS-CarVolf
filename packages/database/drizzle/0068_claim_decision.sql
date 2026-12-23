CREATE TABLE "claim_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"line_ref" uuid NOT NULL,
	"description" text NOT NULL,
	"panel" text,
	"body_action" text,
	"quantity" numeric(14, 3) NOT NULL,
	"unit_price" bigint NOT NULL,
	"taxable_amount" bigint NOT NULL,
	"approved" bigint NOT NULL,
	"note" text,
	"sort_order" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "claim_line_approved" CHECK ("claim_line"."approved" >= 0 and "claim_line"."approved" <= "claim_line"."taxable_amount")
);
--> statement-breakpoint
ALTER TABLE "estimate_line" ADD COLUMN "line_ref" uuid;--> statement-breakpoint
ALTER TABLE "estimate_line" ADD COLUMN "panel" text;--> statement-breakpoint
ALTER TABLE "estimate_line" ADD COLUMN "body_action" text;--> statement-breakpoint
ALTER TABLE "work_order_line" ADD COLUMN "line_ref" uuid;--> statement-breakpoint
ALTER TABLE "work_order_line" ADD COLUMN "panel" text;--> statement-breakpoint
ALTER TABLE "work_order_line" ADD COLUMN "body_action" text;--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD COLUMN "decided_by" text;--> statement-breakpoint
ALTER TABLE "claim_line" ADD CONSTRAINT "claim_line_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_line" ADD CONSTRAINT "claim_line_claim_id_insurance_claim_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."insurance_claim"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "claim_line_claim_ref_uq" ON "claim_line" USING btree ("claim_id","line_ref");--> statement-breakpoint
CREATE INDEX "claim_line_garage_idx" ON "claim_line" USING btree ("garage_id");--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD CONSTRAINT "insurance_claim_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Body Shop estimates made before lines had a lasting reference get one, so their claims can be decided.
UPDATE "estimate_line" l SET "line_ref" = gen_random_uuid()
FROM "estimate" e JOIN "job" j ON j."id" = e."job_id"
WHERE l."estimate_id" = e."id" AND j."product_key" = 'body_shop' AND l."line_ref" IS NULL;
