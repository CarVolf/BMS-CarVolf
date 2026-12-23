ALTER TYPE "public"."stock_reason" ADD VALUE 'supplier_return';--> statement-breakpoint
CREATE TABLE "supplier_return" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"purchase_order_id" uuid,
	"number" text NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"subtotal" bigint DEFAULT 0 NOT NULL,
	"tax_total" bigint DEFAULT 0 NOT NULL,
	"total" bigint DEFAULT 0 NOT NULL,
	"stock_moved" boolean NOT NULL,
	"created_by" text,
	"cancelled_by" text,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_return_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"part_id" uuid NOT NULL,
	"purchase_order_line_id" uuid,
	"stock_movement_id" uuid,
	"quantity" numeric(14, 3) NOT NULL,
	"unit_cost" bigint,
	"tax_rate" bigint NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "supplier_return_line_qty_positive" CHECK ("supplier_return_line"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "supplier_return" ADD CONSTRAINT "supplier_return_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return" ADD CONSTRAINT "supplier_return_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return" ADD CONSTRAINT "supplier_return_supplier_id_supplier_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."supplier"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return" ADD CONSTRAINT "supplier_return_purchase_order_id_purchase_order_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_order"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return" ADD CONSTRAINT "supplier_return_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return" ADD CONSTRAINT "supplier_return_cancelled_by_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_line" ADD CONSTRAINT "supplier_return_line_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_line" ADD CONSTRAINT "supplier_return_line_return_id_supplier_return_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."supplier_return"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_line" ADD CONSTRAINT "supplier_return_line_part_id_part_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."part"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_line" ADD CONSTRAINT "supplier_return_line_purchase_order_line_id_purchase_order_line_id_fk" FOREIGN KEY ("purchase_order_line_id") REFERENCES "public"."purchase_order_line"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_return_line" ADD CONSTRAINT "supplier_return_line_stock_movement_id_stock_movement_id_fk" FOREIGN KEY ("stock_movement_id") REFERENCES "public"."stock_movement"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_return_garage_number_uq" ON "supplier_return" USING btree ("garage_id","number");--> statement-breakpoint
CREATE INDEX "supplier_return_garage_created_idx" ON "supplier_return" USING btree ("garage_id","created_at");--> statement-breakpoint
CREATE INDEX "supplier_return_supplier_idx" ON "supplier_return" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_return_po_idx" ON "supplier_return" USING btree ("purchase_order_id");--> statement-breakpoint
CREATE INDEX "supplier_return_line_return_idx" ON "supplier_return_line" USING btree ("return_id");--> statement-breakpoint
CREATE INDEX "supplier_return_line_part_idx" ON "supplier_return_line" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "supplier_return_line_po_line_idx" ON "supplier_return_line" USING btree ("purchase_order_line_id");--> statement-breakpoint
CREATE INDEX "supplier_return_line_movement_idx" ON "supplier_return_line" USING btree ("stock_movement_id");