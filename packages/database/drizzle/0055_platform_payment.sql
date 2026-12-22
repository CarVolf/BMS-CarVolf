CREATE TYPE "public"."platform_payment_payer" AS ENUM('garage', 'customer', 'other');--> statement-breakpoint
CREATE TYPE "public"."platform_payment_purpose" AS ENUM('plan', 'service_history', 'other');--> statement-breakpoint
CREATE TYPE "public"."platform_payment_status" AS ENUM('awaiting', 'submitted', 'confirmed', 'rejected', 'cancelled');--> statement-breakpoint
CREATE TABLE "platform_payment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"token" text NOT NULL,
	"purpose" "platform_payment_purpose" NOT NULL,
	"payer_type" "platform_payment_payer" NOT NULL,
	"garage_id" uuid,
	"payer_name" text NOT NULL,
	"payer_phone" text,
	"description" text NOT NULL,
	"amount" bigint NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "platform_payment_status" DEFAULT 'awaiting' NOT NULL,
	"method" text,
	"reference" text,
	"paid_to" jsonb,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" text,
	"review_note" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_payment_code_unique" UNIQUE("code"),
	CONSTRAINT "platform_payment_token_unique" UNIQUE("token"),
	CONSTRAINT "platform_payment_amount_positive" CHECK ("platform_payment"."amount" > 0),
	CONSTRAINT "platform_payment_reference_present" CHECK ("platform_payment"."status" not in ('submitted', 'confirmed') or "platform_payment"."reference" is not null)
);
--> statement-breakpoint
ALTER TABLE "platform_payment" ADD CONSTRAINT "platform_payment_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_payment" ADD CONSTRAINT "platform_payment_reviewed_by_user_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_payment" ADD CONSTRAINT "platform_payment_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_payment_status_idx" ON "platform_payment" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "platform_payment_garage_idx" ON "platform_payment" USING btree ("garage_id","created_at");--> statement-breakpoint
CREATE INDEX "platform_payment_reference_idx" ON "platform_payment" USING btree ("reference");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_payment_confirmed_reference_uq" ON "platform_payment" USING btree ("reference") WHERE "platform_payment"."status" = 'confirmed';