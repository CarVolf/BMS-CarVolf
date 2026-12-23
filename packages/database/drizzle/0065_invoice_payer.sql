CREATE TYPE "public"."invoice_payer" AS ENUM('customer', 'insurer');--> statement-breakpoint
CREATE TABLE "insurer" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'insurer' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "insurer_name_unique" UNIQUE("name"),
	CONSTRAINT "insurer_kind_known" CHECK ("insurer"."kind" in ('insurer', 'tpa'))
);
--> statement-breakpoint
CREATE TABLE "insurer_office" (
	"id" uuid PRIMARY KEY NOT NULL,
	"insurer_id" uuid NOT NULL,
	"state_id" uuid NOT NULL,
	"gstin" text NOT NULL,
	"address" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payment" ALTER COLUMN "customer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "payer" "invoice_payer" DEFAULT 'customer' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "insurer_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice" ADD COLUMN "insurer_office_id" uuid;--> statement-breakpoint
ALTER TABLE "payment" ADD COLUMN "insurer_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD COLUMN "tds" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "insurer_office" ADD CONSTRAINT "insurer_office_insurer_id_insurer_id_fk" FOREIGN KEY ("insurer_id") REFERENCES "public"."insurer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurer_office" ADD CONSTRAINT "insurer_office_state_id_state_id_fk" FOREIGN KEY ("state_id") REFERENCES "public"."state"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "insurer_office_state_uq" ON "insurer_office" USING btree ("insurer_id","state_id");--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_insurer_id_insurer_id_fk" FOREIGN KEY ("insurer_id") REFERENCES "public"."insurer"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_insurer_office_id_insurer_office_id_fk" FOREIGN KEY ("insurer_office_id") REFERENCES "public"."insurer_office"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_insurer_id_insurer_id_fk" FOREIGN KEY ("insurer_id") REFERENCES "public"."insurer"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
-- The app has always allowed one open invoice per job. If any job has two, stop and name them: which
-- one is right is a person's decision, and nothing is changed until it is made.
DO $$
DECLARE jobs text;
BEGIN
  SELECT string_agg(j."job_number", ', ') INTO jobs
  FROM "job" j
  WHERE (SELECT count(*) FROM "invoice" i WHERE i."job_id" = j."id" AND i."status" IN ('draft', 'issued')) > 1;
  IF jobs IS NOT NULL THEN
    RAISE EXCEPTION 'These jobs have more than one open invoice: %. Void or delete the wrong ones, then migrate again.', jobs;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_job_payer_open_uq" ON "invoice" USING btree ("job_id","payer") WHERE "invoice"."status" in ('draft', 'issued');--> statement-breakpoint
CREATE INDEX "invoice_insurer_idx" ON "invoice" USING btree ("insurer_id");--> statement-breakpoint
CREATE INDEX "payment_insurer_idx" ON "payment" USING btree ("insurer_id");--> statement-breakpoint
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_payer_insurer" CHECK (("invoice"."payer" = 'insurer') = ("invoice"."insurer_id" is not null));--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_one_payer" CHECK (num_nonnulls("payment"."customer_id", "payment"."insurer_id") = 1);--> statement-breakpoint
ALTER TABLE "payment_allocation" ADD CONSTRAINT "payment_allocation_tds" CHECK ("payment_allocation"."tds" >= 0 and "payment_allocation"."tds" <= "payment_allocation"."amount");