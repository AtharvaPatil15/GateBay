-- How many sandboxes are alive, for the health page. A number only; the web role cannot read the sandbox table.
CREATE FUNCTION demo_live_count() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM sandbox WHERE hard_expires_at > now()
$$;
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION demo_live_count() OWNER TO app_definer;
REVOKE ALL ON FUNCTION demo_live_count() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION demo_live_count() TO app_rw;
REVOKE CREATE ON SCHEMA public FROM app_definer;
