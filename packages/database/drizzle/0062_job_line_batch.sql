ALTER TABLE "work_order_line" ADD COLUMN "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "work_order_line" ADD COLUMN "expired_reason" text;--> statement-breakpoint
ALTER TABLE "work_order_line" ADD CONSTRAINT "work_order_line_batch_id_stock_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."stock_batch"("id") ON DELETE set null ON UPDATE no action;