CREATE TYPE "public"."stock_count_kind" AS ENUM('opening', 'full', 'partial');--> statement-breakpoint
CREATE TYPE "public"."stock_count_status" AS ENUM('counting', 'submitted', 'approved', 'cancelled');--> statement-breakpoint
CREATE TABLE "stock_count" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"number" text NOT NULL,
	"kind" "stock_count_kind" NOT NULL,
	"status" "stock_count_status" DEFAULT 'counting' NOT NULL,
	"categories" text[],
	"note" text,
	"created_by" text,
	"submitted_by" text,
	"submitted_at" timestamp with time zone,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_count_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"part_id" uuid NOT NULL,
	"counted" numeric(14, 3) NOT NULL,
	"on_hand_when_counted" numeric(14, 3) NOT NULL,
	"counted_by" text,
	"counted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	CONSTRAINT "stock_count_line_counted_nonneg" CHECK ("stock_count_line"."counted" >= 0)
);
--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_submitted_by_user_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count" ADD CONSTRAINT "stock_count_closed_by_user_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_count_id_stock_count_id_fk" FOREIGN KEY ("count_id") REFERENCES "public"."stock_count"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_part_id_part_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."part"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_line" ADD CONSTRAINT "stock_count_line_counted_by_user_id_fk" FOREIGN KEY ("counted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_garage_number_uq" ON "stock_count" USING btree ("garage_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_branch_open_uq" ON "stock_count" USING btree ("branch_id") WHERE "stock_count"."status" in ('counting','submitted');--> statement-breakpoint
CREATE INDEX "stock_count_garage_branch_idx" ON "stock_count" USING btree ("garage_id","branch_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_line_part_uq" ON "stock_count_line" USING btree ("count_id","part_id");--> statement-breakpoint
CREATE INDEX "stock_count_line_part_idx" ON "stock_count_line" USING btree ("part_id");