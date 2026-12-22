-- Known issue 48: how many times an owner invitation has been used is kept in the database, so a restart does not give
-- a leaked invitation a fresh allowance and two web processes share one count. Only a hash of the invitation is kept.
CREATE TABLE demo_invite_use (
  invite_hash   text PRIMARY KEY,
  uses          integer NOT NULL CHECK (uses >= 1),
  first_used_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE demo_invite_use ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_invite_use FORCE ROW LEVEL SECURITY;
REVOKE ALL ON demo_invite_use FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON demo_invite_use TO app_definer;
CREATE POLICY definer_all ON demo_invite_use FOR ALL TO app_definer USING (true) WITH CHECK (true);

-- True when the use is allowed (and counted); false once the invitation has been used p_max times.
CREATE FUNCTION demo_use_invite(p_hash text, p_max integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  DELETE FROM demo_invite_use WHERE first_used_at < now() - interval '60 days';
  INSERT INTO demo_invite_use (invite_hash, uses) VALUES (p_hash, 1)
  ON CONFLICT (invite_hash) DO UPDATE SET uses = demo_invite_use.uses + 1
    WHERE demo_invite_use.uses < p_max
  RETURNING uses INTO n;
  RETURN n IS NOT NULL;
END $$;

-- Ownership transfer needs CREATE on the schema for the new owner. Held only for this step.
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION demo_use_invite(text, integer) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION demo_use_invite(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION demo_use_invite(text, integer) TO app_rw;
