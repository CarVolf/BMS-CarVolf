CREATE TABLE "garage_service_category_exclusion" (
	"garage_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "garage_service_category_exclusion_garage_id_category_id_pk" PRIMARY KEY("garage_id","category_id")
);
--> statement-breakpoint
ALTER TABLE "garage_service_category_exclusion" ADD CONSTRAINT "garage_service_category_exclusion_garage_id_garage_id_fk" FOREIGN KEY ("garage_id") REFERENCES "public"."garage"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "garage_service_category_exclusion" ADD CONSTRAINT "garage_service_category_exclusion_category_id_service_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."service_category"("id") ON DELETE cascade ON UPDATE no action;