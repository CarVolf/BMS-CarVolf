CREATE TYPE "public"."stock_transfer_status" AS ENUM('draft', 'sent', 'completed', 'cancelled');--> statement-breakpoint
CREATE TABLE "stock_transfer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"number" text NOT NULL,
	"from_branch_id" uuid NOT NULL,
	"to_branch_id" uuid NOT NULL,
	"status" "stock_transfer_status" DEFAULT 'draft' NOT NULL,
	"note" text,
	"write_off_reason" text,
	"created_by" text,
	"sent_by" text,
	"sent_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfer_two_branches" CHECK ("stock_transfer"."from_branch_id" <> "stock_transfer"."to_branch_id")
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"part_id" uuid NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"received" numeric(14, 3) DEFAULT '0' NOT NULL,
	"returned" numeric(14, 3) DEFAULT '0' NOT NULL,
	"written_off" numeric(14, 3) DEFAULT '0' NOT NULL,
	"value" bigint,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "stock_transfer_line_qty_positive" CHECK ("stock_transfer_line"."quantity" > 0),
	CONSTRAINT "stock_transfer_line_settled" CHECK ("stock_transfer_line"."received" >= 0 and "stock_transfer_line"."returned" >= 0 and "stock_transfer_line"."written_off" >= 0 and "stock_transfer_line"."received" + "stock_transfer_line"."returned" + "stock_transfer_line"."written_off" <= "stock_transfer_line"."quantity")
);
--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_from_branch_id_branch_id_fk" FOREIGN KEY ("from_branch_id") REFERENCES "public"."branch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_to_branch_id_branch_id_fk" FOREIGN KEY ("to_branch_id") REFERENCES "public"."branch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer" ADD CONSTRAINT "stock_transfer_sent_by_user_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_transfer_id_stock_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."stock_transfer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_line" ADD CONSTRAINT "stock_transfer_line_part_id_part_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."part"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_transfer_garage_number_uq" ON "stock_transfer" USING btree ("garage_id","number");--> statement-breakpoint
CREATE INDEX "stock_transfer_garage_created_idx" ON "stock_transfer" USING btree ("garage_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_transfer_to_status_idx" ON "stock_transfer" USING btree ("to_branch_id","status");--> statement-breakpoint
CREATE INDEX "stock_transfer_from_status_idx" ON "stock_transfer" USING btree ("from_branch_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_transfer_line_part_uq" ON "stock_transfer_line" USING btree ("transfer_id","part_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_line_part_idx" ON "stock_transfer_line" USING btree ("part_id");