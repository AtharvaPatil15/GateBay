-- Stage 0 spike table. Proves the RLS pattern before the real schema (doc 03 section 3).
-- Removed or replaced when Stage 1 migrations land.
CREATE TABLE "spike_item" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "building_id" UUID NOT NULL,
  "label" TEXT NOT NULL,
  CONSTRAINT "spike_item_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "spike_item" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "spike_item" FORCE ROW LEVEL SECURITY;

-- current_setting(..., true) returns NULL when unset; NULLIF turns '' into NULL.
-- NULL = anything is not true, so an unset context matches no rows.
CREATE POLICY "spike_item_tenant" ON "spike_item"
  USING ("building_id" = NULLIF(current_setting('app.building_id', true), '')::uuid)
  WITH CHECK ("building_id" = NULLIF(current_setting('app.building_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON "spike_item" TO app_rw;
