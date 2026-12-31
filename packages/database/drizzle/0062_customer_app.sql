CREATE TYPE "public"."appointment_status" AS ENUM('requested', 'confirmed', 'declined', 'cancelled', 'checked_in', 'no_show');--> statement-breakpoint
CREATE TYPE "public"."customer_link_status" AS ENUM('requested', 'linked', 'declined', 'revoked');--> statement-breakpoint
CREATE TABLE "customer_account" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"phone_number" text,
	"consent_at" timestamp with time zone,
	"consent_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_account_email_unique" UNIQUE("email"),
	CONSTRAINT "customer_account_email_lower" CHECK ("customer_account"."email" = lower("customer_account"."email"))
);
--> statement-breakpoint
CREATE TABLE "customer_account_vehicle" (
	"id" uuid PRIMARY KEY NOT NULL,
	"customer_account_id" text NOT NULL,
	"registration_no" text NOT NULL,
	"registration_key" text NOT NULL,
	"make" text NOT NULL,
	"model" text NOT NULL,
	"fuel" text,
	"current_since" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_auth_account" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"customer_account_id" text NOT NULL,
	"account_vehicle_id" uuid,
	"status" "customer_link_status" DEFAULT 'requested' NOT NULL,
	"customer_id" uuid,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	"decline_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_link_linked_customer" CHECK ("customer_link"."status" <> 'linked' or "customer_link"."customer_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "customer_session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "customer_verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "appointment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"garage_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" "appointment_status" DEFAULT 'requested' NOT NULL,
	"booked_via" text DEFAULT 'staff' NOT NULL,
	"customer_link_id" uuid,
	"customer_id" uuid,
	"vehicle_id" uuid,
	"contact_name" text NOT NULL,
	"contact_phone" text NOT NULL,
	"registration_no" text,
	"vehicle_name" text,
	"services" text[] DEFAULT '{}' NOT NULL,
	"problem" text,
	"requested_for" timestamp with time zone NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_reason" text,
	"closed_by" text,
	"notes" text,
	"job_id" uuid,
	"idempotency_key" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appointment_booked_via_check" CHECK ("appointment"."booked_via" in ('staff', 'customer_app'))
);
--> statement-breakpoint
ALTER TABLE "customer_account_vehicle" ADD CONSTRAINT "customer_account_vehicle_customer_account_id_customer_account_id_fk" FOREIGN KEY ("customer_account_id") REFERENCES "public"."customer_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_account_vehicle" ADD CONSTRAINT "customer_account_vehicle_fuel_fuel_master_code_fk" FOREIGN KEY ("fuel") REFERENCES "public"."fuel_master"("code") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "customer_auth_account" ADD CONSTRAINT "customer_auth_account_user_id_customer_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."customer_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_link" ADD CONSTRAINT "customer_link_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_link" ADD CONSTRAINT "customer_link_customer_account_id_customer_account_id_fk" FOREIGN KEY ("customer_account_id") REFERENCES "public"."customer_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_link" ADD CONSTRAINT "customer_link_account_vehicle_id_customer_account_vehicle_id_fk" FOREIGN KEY ("account_vehicle_id") REFERENCES "public"."customer_account_vehicle"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_link" ADD CONSTRAINT "customer_link_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_session" ADD CONSTRAINT "customer_session_user_id_customer_account_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."customer_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_branch_id_branch_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_customer_link_id_customer_link_id_fk" FOREIGN KEY ("customer_link_id") REFERENCES "public"."customer_link"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_customer_id_customer_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customer"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_vehicle_id_vehicle_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicle"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_job_id_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."job"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment" ADD CONSTRAINT "appointment_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_account_vehicle_reg_uq" ON "customer_account_vehicle" USING btree ("customer_account_id","registration_key");--> statement-breakpoint
CREATE INDEX "customer_auth_account_user_idx" ON "customer_auth_account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_auth_account_provider_uq" ON "customer_auth_account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_link_garage_account_uq" ON "customer_link" USING btree ("garage_id","customer_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_link_customer_uq" ON "customer_link" USING btree ("garage_id","customer_id") WHERE "customer_link"."status" = 'linked';--> statement-breakpoint
CREATE INDEX "customer_link_garage_status_idx" ON "customer_link" USING btree ("garage_id","status","created_at");--> statement-breakpoint
CREATE INDEX "customer_link_account_idx" ON "customer_link" USING btree ("customer_account_id");--> statement-breakpoint
CREATE INDEX "customer_session_user_idx" ON "customer_session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "customer_verification_identifier_idx" ON "customer_verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "appointment_branch_status_idx" ON "appointment" USING btree ("garage_id","branch_id","status","scheduled_for");--> statement-breakpoint
CREATE INDEX "appointment_link_idx" ON "appointment" USING btree ("customer_link_id");--> statement-breakpoint
CREATE INDEX "appointment_customer_idx" ON "appointment" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "appointment_vehicle_idx" ON "appointment" USING btree ("vehicle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_job_uq" ON "appointment" USING btree ("job_id") WHERE "appointment"."job_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_garage_idempotency_uq" ON "appointment" USING btree ("garage_id","idempotency_key") WHERE "appointment"."idempotency_key" is not null;