CREATE TYPE "public"."brought_by_relation" AS ENUM('family', 'sibling', 'friend', 'driver', 'employee', 'other');--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "brought_by_customer_id" uuid;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "brought_by_name" text;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "brought_by_phone" text;--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "brought_by_relation" "brought_by_relation";--> statement-breakpoint
ALTER TABLE "job" ADD COLUMN "brought_by_authorized" boolean;--> statement-breakpoint
ALTER TABLE "job" ADD CONSTRAINT "job_brought_by_customer_id_customer_id_fk" FOREIGN KEY ("brought_by_customer_id") REFERENCES "public"."customer"("id") ON DELETE set null ON UPDATE no action;