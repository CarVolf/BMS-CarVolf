ALTER TABLE "stock_level" ADD COLUMN "value" bigint;--> statement-breakpoint
ALTER TABLE "stock_level" ADD COLUMN "unit_cost" bigint;--> statement-breakpoint
ALTER TABLE "stock_movement" ADD COLUMN "value" bigint;