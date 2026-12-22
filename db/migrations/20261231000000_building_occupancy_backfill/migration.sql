-- The Stage 2 migration backfilled building_occupancy as app_migrate, and row-level security hid every building
-- from that role, so existing buildings got no counter row (a new building gets one from the trigger). A missing
-- row made gate_commit compute a null "full" flag and fail. This function creates the missing rows as the
-- definer, and the worker's nightly recompute calls it too, so the gap can never come back.
CREATE FUNCTION ensure_building_occupancy() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  INSERT INTO building_occupancy (building_id) SELECT id FROM building ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION ensure_building_occupancy() OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION ensure_building_occupancy() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ensure_building_occupancy() TO app_migrate, app_worker;

SELECT ensure_building_occupancy();

REVOKE EXECUTE ON FUNCTION ensure_building_occupancy() FROM app_migrate;
