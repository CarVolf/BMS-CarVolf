CREATE TABLE "stock_batch" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"part_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"batch_no" text,
	"expires_on" date,
	"on_hand" numeric(14, 3) DEFAULT '0' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_batch_uq" UNIQUE NULLS NOT DISTINCT("part_id","branch_id","batch_no","expires_on"),
	CONSTRAINT "stock_batch_on_hand" CHECK ("stock_batch"."on_hand" >= 0 or ("stock_batch"."batch_no" is null and "stock_batch"."expires_on" is null))
);
--> statement-breakpoint
ALTER TABLE "part" ADD COLUMN "track_batches" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_batch" ADD CONSTRAINT "stock_batch_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_batch" ADD CONSTRAINT "stock_batch_part_id_part_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."part"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_batch" ADD CONSTRAINT "stock_batch_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_batch_garage_expiry_idx" ON "stock_batch" USING btree ("garage_id","branch_id","expires_on");--> statement-breakpoint
ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_batch_id_stock_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."stock_batch"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_movement_batch_idx" ON "stock_movement" USING btree ("batch_id") WHERE "stock_movement"."batch_id" is not null;