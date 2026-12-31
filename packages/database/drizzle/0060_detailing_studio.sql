ALTER TABLE "garage_service" ADD COLUMN "size_prices" jsonb;--> statement-breakpoint
ALTER TABLE "vehicle" ADD COLUMN "car_size" text;--> statement-breakpoint
ALTER TABLE "work_order_inspection_point" ADD COLUMN "phase" text;--> statement-breakpoint
ALTER TABLE "vehicle" ADD CONSTRAINT "vehicle_car_size_check" CHECK ("vehicle"."car_size" in ('hatchback', 'sedan', 'suv', 'luxury'));--> statement-breakpoint
ALTER TABLE "work_order_inspection_point" ADD CONSTRAINT "wo_inspection_point_phase_check" CHECK ("work_order_inspection_point"."phase" in ('before', 'after'));