CREATE TYPE "public"."supplier_bill_status" AS ENUM('draft', 'posted', 'void');--> statement-breakpoint
CREATE TABLE "supplier_bill" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"number" text,
	"supplier_bill_no" text NOT NULL,
	"bill_date" date NOT NULL,
	"financial_year" text NOT NULL,
	"due_date" date NOT NULL,
	"status" "supplier_bill_status" DEFAULT 'draft' NOT NULL,
	"is_inter_state" boolean DEFAULT false NOT NULL,
	"taxable_amount" bigint DEFAULT 0 NOT NULL,
	"cgst" bigint DEFAULT 0 NOT NULL,
	"sgst" bigint DEFAULT 0 NOT NULL,
	"igst" bigint DEFAULT 0 NOT NULL,
	"round_off" bigint DEFAULT 0 NOT NULL,
	"total" bigint DEFAULT 0 NOT NULL,
	"amount_paid" bigint DEFAULT 0 NOT NULL,
	"amount_credited" bigint DEFAULT 0 NOT NULL,
	"note" text,
	"created_by" text,
	"posted_by" text,
	"posted_at" timestamp with time zone,
	"voided_by" text,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_bill_settled_le_total" CHECK ("supplier_bill"."amount_paid" >= 0 and "supplier_bill"."amount_credited" >= 0 and "supplier_bill"."amount_paid" + "supplier_bill"."amount_credited" <= "supplier_bill"."total")
);
--> statement-breakpoint
CREATE TABLE "supplier_bill_line" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"part_id" uuid,
	"purchase_order_line_id" uuid,
	"stock_movement_id" uuid,
	"description" text NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"unit_cost" bigint NOT NULL,
	"tax_rate" bigint NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "supplier_bill_line_qty_positive" CHECK ("supplier_bill_line"."quantity" > 0),
	CONSTRAINT "supplier_bill_line_one_source" CHECK ("supplier_bill_line"."purchase_order_line_id" is null or "supplier_bill_line"."stock_movement_id" is null)
);
--> statement-breakpoint
CREATE TABLE "supplier_credit_allocation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_credit_allocation_positive" CHECK ("supplier_credit_allocation"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_payment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"number" text NOT NULL,
	"method" "payment_method" NOT NULL,
	"amount" bigint NOT NULL,
	"reference" text,
	"paid_on" date NOT NULL,
	"note" text,
	"created_by" text,
	"cancelled_by" text,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_payment_amount_positive" CHECK ("supplier_payment"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_payment_allocation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "supplier_payment_allocation_positive" CHECK ("supplier_payment_allocation"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_supplier_id_supplier_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."supplier"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_posted_by_user_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill" ADD CONSTRAINT "supplier_bill_voided_by_user_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_line" ADD CONSTRAINT "supplier_bill_line_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_line" ADD CONSTRAINT "supplier_bill_line_bill_id_supplier_bill_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_line" ADD CONSTRAINT "supplier_bill_line_part_id_part_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."part"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_line" ADD CONSTRAINT "supplier_bill_line_purchase_order_line_id_purchase_order_line_id_fk" FOREIGN KEY ("purchase_order_line_id") REFERENCES "public"."purchase_order_line"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_line" ADD CONSTRAINT "supplier_bill_line_stock_movement_id_stock_movement_id_fk" FOREIGN KEY ("stock_movement_id") REFERENCES "public"."stock_movement"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_allocation" ADD CONSTRAINT "supplier_credit_allocation_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_allocation" ADD CONSTRAINT "supplier_credit_allocation_return_id_supplier_return_id_fk" FOREIGN KEY ("return_id") REFERENCES "public"."supplier_return"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_allocation" ADD CONSTRAINT "supplier_credit_allocation_bill_id_supplier_bill_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bill"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_credit_allocation" ADD CONSTRAINT "supplier_credit_allocation_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_supplier_id_supplier_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."supplier"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment" ADD CONSTRAINT "supplier_payment_cancelled_by_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocation" ADD CONSTRAINT "supplier_payment_allocation_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocation" ADD CONSTRAINT "supplier_payment_allocation_payment_id_supplier_payment_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."supplier_payment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_payment_allocation" ADD CONSTRAINT "supplier_payment_allocation_bill_id_supplier_bill_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bill"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bill_garage_number_uq" ON "supplier_bill" USING btree ("garage_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bill_no_uq" ON "supplier_bill" USING btree ("garage_id","supplier_id","financial_year",lower("supplier_bill_no")) WHERE "supplier_bill"."status" <> 'void';--> statement-breakpoint
CREATE INDEX "supplier_bill_garage_status_due_idx" ON "supplier_bill" USING btree ("garage_id","status","due_date");--> statement-breakpoint
CREATE INDEX "supplier_bill_supplier_idx" ON "supplier_bill" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_line_bill_idx" ON "supplier_bill_line" USING btree ("bill_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_line_part_idx" ON "supplier_bill_line" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_line_po_line_idx" ON "supplier_bill_line" USING btree ("purchase_order_line_id");--> statement-breakpoint
CREATE INDEX "supplier_bill_line_movement_idx" ON "supplier_bill_line" USING btree ("stock_movement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_credit_allocation_uq" ON "supplier_credit_allocation" USING btree ("return_id","bill_id");--> statement-breakpoint
CREATE INDEX "supplier_credit_allocation_bill_idx" ON "supplier_credit_allocation" USING btree ("bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_payment_garage_number_uq" ON "supplier_payment" USING btree ("garage_id","number");--> statement-breakpoint
CREATE INDEX "supplier_payment_garage_paid_idx" ON "supplier_payment" USING btree ("garage_id","paid_on");--> statement-breakpoint
CREATE INDEX "supplier_payment_supplier_idx" ON "supplier_payment" USING btree ("supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_payment_allocation_uq" ON "supplier_payment_allocation" USING btree ("payment_id","bill_id");--> statement-breakpoint
CREATE INDEX "supplier_payment_allocation_bill_idx" ON "supplier_payment_allocation" USING btree ("bill_id");