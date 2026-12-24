ALTER TYPE "public"."billing_cycle" ADD VALUE 'infinite';--> statement-breakpoint
ALTER TABLE "plan" ADD COLUMN "billing_cycle" "billing_cycle";