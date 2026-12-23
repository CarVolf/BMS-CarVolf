CREATE TYPE "public"."claim_kind" AS ENUM('cashless', 'reimbursement');--> statement-breakpoint
CREATE TYPE "public"."claim_status" AS ENUM('intimated', 'survey_pending', 'estimate_sent', 'approved', 'partly_approved', 'rejected', 're_inspection');--> statement-breakpoint
CREATE TABLE "insurance_claim" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"number" text NOT NULL,
	"insurer_id" uuid NOT NULL,
	"tpa_id" uuid,
	"kind" "claim_kind" NOT NULL,
	"status" "claim_status" DEFAULT 'intimated' NOT NULL,
	"policy_no" text NOT NULL,
	"insurer_claim_no" text,
	"accident_on" date NOT NULL,
	"surveyor_name" text,
	"surveyor_phone" text,
	"survey_on" date,
	"survey_notes" text,
	"excess" bigint DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "insurance_claim_jobId_unique" UNIQUE("job_id"),
	CONSTRAINT "insurance_claim_excess" CHECK ("insurance_claim"."excess" >= 0)
);
--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD CONSTRAINT "insurance_claim_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD CONSTRAINT "insurance_claim_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD CONSTRAINT "insurance_claim_insurer_id_insurer_id_fk" FOREIGN KEY ("insurer_id") REFERENCES "public"."insurer"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD CONSTRAINT "insurance_claim_tpa_id_insurer_id_fk" FOREIGN KEY ("tpa_id") REFERENCES "public"."insurer"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_claim" ADD CONSTRAINT "insurance_claim_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "insurance_claim_garage_number_uq" ON "insurance_claim" USING btree ("garage_id","number");--> statement-breakpoint
CREATE INDEX "insurance_claim_garage_status_idx" ON "insurance_claim" USING btree ("garage_id","status","created_at");--> statement-breakpoint
CREATE INDEX "insurance_claim_insurer_idx" ON "insurance_claim" USING btree ("insurer_id");--> statement-breakpoint
CREATE INDEX "insurance_claim_tpa_idx" ON "insurance_claim" USING btree ("tpa_id");