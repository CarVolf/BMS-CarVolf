CREATE INDEX "estimate_line_part_idx" ON "estimate_line" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "purchase_order_line_part_idx" ON "purchase_order_line" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "invoice_line_part_idx" ON "invoice_line" USING btree ("part_id");