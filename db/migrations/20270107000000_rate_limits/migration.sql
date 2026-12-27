-- Known issues 12, 42 and 47: the counters behind every limit are kept here instead of in the memory of one web process,
-- so a restart does not reset them and several processes share them. A key is a keyed hash made by the web app: no
-- email or address is stored. No role reads or writes the table; the functions below are the only way in.
CREATE TABLE rate_limit (
  key_hash   text PRIMARY KEY,
  hits       integer NOT NULL CHECK (hits >= 1),
  window_end timestamptz NOT NULL
);
ALTER TABLE rate_limit ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit FORCE ROW LEVEL SECURITY;
REVOKE ALL ON rate_limit FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit TO app_definer;
CREATE POLICY definer_all ON rate_limit FOR ALL TO app_definer USING (true) WITH CHECK (true);

-- Counts one attempt on every key, or on none of them when one is at its limit, and says whether it was allowed. The
-- row lock makes parallel attempts take turns, so exactly the limit gets through. Keys are visited in one order
-- everywhere, so two calls cannot wait for each other. A window starts with its first attempt; one that has ended
-- counts for nothing, whether or not the row is still there.
CREATE FUNCTION rate_limit_take(p_keys text[], p_limits integer[], p_seconds integer[]) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_now timestamptz := clock_timestamp(); k record;
BEGIN
  FOR k IN SELECT u.key, u.max, u.secs FROM unnest(p_keys, p_limits, p_seconds) AS u(key, max, secs) ORDER BY u.key LOOP
    INSERT INTO rate_limit AS r (key_hash, hits, window_end)
    VALUES (k.key, 1, v_now + make_interval(secs => k.secs))
    ON CONFLICT (key_hash) DO UPDATE
      SET hits = CASE WHEN r.window_end <= v_now THEN 1 ELSE r.hits + 1 END,
          window_end = CASE WHEN r.window_end <= v_now THEN excluded.window_end ELSE r.window_end END
      WHERE r.window_end <= v_now OR r.hits < k.max;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'limit reached' USING ERRCODE = 'GB429'; -- undoes the keys already counted by this call
    END IF;
  END LOOP;
  RETURN true;
EXCEPTION WHEN SQLSTATE 'GB429' THEN
  RETURN false;
END $$;

-- Gives back one attempt on each key: it turned out not to be a wrong guess.
CREATE FUNCTION rate_limit_refund(p_keys text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k text; v_hits integer;
BEGIN
  FOR k IN SELECT u.key FROM unnest(p_keys) AS u(key) ORDER BY u.key LOOP
    SELECT hits INTO v_hits FROM rate_limit WHERE key_hash = k AND window_end > clock_timestamp() FOR UPDATE;
    IF v_hits = 1 THEN
      DELETE FROM rate_limit WHERE key_hash = k;
    ELSIF v_hits > 1 THEN
      UPDATE rate_limit SET hits = hits - 1 WHERE key_hash = k;
    END IF;
  END LOOP;
END $$;

CREATE FUNCTION rate_limit_clear(p_keys text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k text;
BEGIN
  FOR k IN SELECT u.key FROM unnest(p_keys) AS u(key) ORDER BY u.key LOOP
    DELETE FROM rate_limit WHERE key_hash = k;
  END LOOP;
END $$;

-- For the worker: removes the rows whose window has ended. A row somebody is counting on right now is left for later.
CREATE FUNCTION rate_limit_sweep() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  DELETE FROM rate_limit WHERE key_hash IN
    (SELECT key_hash FROM rate_limit WHERE window_end <= clock_timestamp() FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Ownership transfer needs CREATE on the schema for the new owner. Held only for this step.
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION rate_limit_take(text[], integer[], integer[]) OWNER TO app_definer;
ALTER FUNCTION rate_limit_refund(text[]) OWNER TO app_definer;
ALTER FUNCTION rate_limit_clear(text[]) OWNER TO app_definer;
ALTER FUNCTION rate_limit_sweep() OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION rate_limit_take(text[], integer[], integer[]), rate_limit_refund(text[]),
  rate_limit_clear(text[]), rate_limit_sweep() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rate_limit_take(text[], integer[], integer[]), rate_limit_refund(text[]),
  rate_limit_clear(text[]) TO app_rw;
GRANT EXECUTE ON FUNCTION rate_limit_sweep() TO app_worker;
