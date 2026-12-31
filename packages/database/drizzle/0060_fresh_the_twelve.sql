ALTER TABLE "customer_account" ADD COLUMN "consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer_account" ADD COLUMN "consent_version" text;--> statement-breakpoint
ALTER TABLE "customer_account_vehicle" ADD COLUMN "current_since" timestamp with time zone DEFAULT now() NOT NULL;