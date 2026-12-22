CREATE TABLE "branch_product" (
	"garage_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"product_key" text NOT NULL,
	CONSTRAINT "branch_product_branch_id_product_key_pk" PRIMARY KEY("branch_id","product_key")
);
--> statement-breakpoint
CREATE TABLE "garage_product" (
	"garage_id" uuid NOT NULL,
	"product_key" text NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	CONSTRAINT "garage_product_garage_id_product_key_pk" PRIMARY KEY("garage_id","product_key")
);
--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "product_key" text DEFAULT 'garage' NOT NULL;--> statement-breakpoint
ALTER TABLE "branch_product" ADD CONSTRAINT "branch_product_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_product" ADD CONSTRAINT "branch_product_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "garage_product" ADD CONSTRAINT "garage_product_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "garage_product" ADD CONSTRAINT "garage_product_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Every existing garage, archived ones included (they can be restored), gets the two product lines
-- its screens belong to today: Garage and Inventory Management (DEFAULT_PRODUCTS in
-- packages/config/src/products.ts). branch_product stays empty: every branch uses every line.
INSERT INTO "garage_product" ("garage_id", "product_key")
SELECT g."id", p."key"
FROM "garage" g
CROSS JOIN (VALUES ('garage'), ('inventory')) AS p("key")
ON CONFLICT ("garage_id", "product_key") DO NOTHING;
