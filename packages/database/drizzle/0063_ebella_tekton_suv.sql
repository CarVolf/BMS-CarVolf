-- The Toyota Urban Cruiser Ebella was listed as a sedan and the Nissan Tekton as a pickup; both are
-- SUVs. The seed file has the same fix. Only the old wrong values change, so a body type someone
-- already corrected in the console is kept.
UPDATE "vehicle_model" vm
SET "body_type" = 'suv', "updated_at" = now()
FROM "vehicle_make" mk, (VALUES
  ('Toyota', 'Urban Cruiser Ebella', 'sedan'),
  ('Nissan', 'Tekton', 'pickup')
) AS f(make, model, wrong)
WHERE mk."id" = vm."make_id"
  AND lower(mk."name") = lower(f.make)
  AND lower(vm."name") = lower(f.model)
  AND lower(vm."body_type") = f.wrong;
