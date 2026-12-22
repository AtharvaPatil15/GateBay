-- Known issue 41 / HANDOFF section 8: a switch that stops new demo sandboxes at once, without a redeploy.
-- One row, read through a definer function by the web app, flipped by the owner with `npm run demo:pause`.
CREATE TABLE demo_control (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  paused     boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO demo_control (id, paused) VALUES (true, false);
ALTER TABLE demo_control ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_control FORCE ROW LEVEL SECURITY;
REVOKE ALL ON demo_control FROM PUBLIC;
GRANT SELECT, UPDATE ON demo_control TO app_definer;
CREATE POLICY definer_all ON demo_control FOR ALL TO app_definer USING (true) WITH CHECK (true);

CREATE FUNCTION demo_is_paused() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT paused FROM demo_control WHERE id
$$;
CREATE FUNCTION demo_set_paused(p_paused boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE demo_control SET paused = p_paused, updated_at = now() WHERE id;
  INSERT INTO audit_log (actor_kind, action, subject_type, detail)
  VALUES ('SYSTEM', CASE WHEN p_paused THEN 'demo.paused' ELSE 'demo.resumed' END, 'demo', '{}');
  RETURN p_paused;
END $$;

-- Ownership transfer needs CREATE on the schema for the new owner. Held only for this step.
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION demo_is_paused() OWNER TO app_definer;
ALTER FUNCTION demo_set_paused(boolean) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION demo_is_paused() FROM PUBLIC;
REVOKE ALL ON FUNCTION demo_set_paused(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION demo_is_paused() TO app_rw;
-- Only the owner's migration role can flip it; the web app cannot.
GRANT EXECUTE ON FUNCTION demo_set_paused(boolean) TO app_migrate;
