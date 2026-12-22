-- The tablet of a sandbox that was created in the last two minutes: used once to start the visitor's first
-- guard session. It returns an id only (never the key), for sandbox buildings only, and only while fresh.
CREATE FUNCTION demo_device_of(p_building uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.id
    FROM guard_device d
    JOIN building b ON b.id = d.building_id
    JOIN organisation o ON o.id = b.organisation_id
    JOIN sandbox s ON s.id = o.sandbox_id
   WHERE d.building_id = p_building AND d.revoked_at IS NULL AND s.created_at > now() - interval '2 minutes'
   ORDER BY d.created_at LIMIT 1
$$;
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION demo_device_of(uuid) OWNER TO app_definer;
REVOKE ALL ON FUNCTION demo_device_of(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION demo_device_of(uuid) TO app_rw;
REVOKE CREATE ON SCHEMA public FROM app_definer;
