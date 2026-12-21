CREATE TABLE "directory_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"admin_user_id" text,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text
);
--> statement-breakpoint
ALTER TABLE "directory_grant" ADD CONSTRAINT "directory_grant_admin_user_id_user_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "directory_grant_admin_open_idx" ON "directory_grant" USING btree ("admin_user_id","ended_at");