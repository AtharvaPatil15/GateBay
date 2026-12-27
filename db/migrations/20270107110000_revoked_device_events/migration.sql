-- Known issue 21: entries saved on a phone whose device was then revoked could never reach the server. The phone may
-- now hand them over for the manager to look at. They become sync issues and nothing else: no gate event, no counter,
-- no approval used up.

CREATE INDEX gate_sync_issue_revoked_idx ON gate_sync_issue (device_id) WHERE kind = 'REVOKED_DEVICE';

-- Runs with no tenant context, because the session is over: the token hash names the session, and the device and the
-- building come from it, never from the caller. Answers 'ok', 'full' (this device reached its limit, so some were left
-- out) or 'refused', and nothing about what is stored.
CREATE FUNCTION gate_quarantine(p_token_hash text, p_events jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_device uuid;
  v_building uuid;
  v_room integer;
  v_left integer;
BEGIN
  IF jsonb_typeof(p_events) IS DISTINCT FROM 'array' OR jsonb_array_length(p_events) > 200 THEN
    RAISE EXCEPTION 'invalid events' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- The device row is locked, so two uploads at once take turns: neither can pass the limit or store an event twice.
  SELECT d.id, d.building_id INTO v_device, v_building
    FROM session s JOIN guard_device d ON d.id = s.device_id AND d.building_id = s.active_building_id
   WHERE s.token_hash = p_token_hash AND s.revoked_at = d.revoked_at AND d.revoked_at > now() - interval '72 hours'
     FOR UPDATE OF d;
  IF NOT FOUND THEN RETURN 'refused'; END IF;
  SELECT 1000 - count(*) INTO v_room FROM gate_sync_issue WHERE device_id = v_device AND kind = 'REVOKED_DEVICE';

  WITH fresh AS (
    SELECT DISTINCT ON (e.id) e.*
      FROM jsonb_to_recordset(p_events) AS e(id uuid, plate text, direction gate_direction, at timestamptz)
     WHERE e.id IS NOT NULL AND e.at IS NOT NULL AND e.plate ~ '^[A-Z0-9]{6,12}$'
       -- Sent before the device was revoked, with the answer lost on the way: it is in the log already.
       AND NOT EXISTS (SELECT 1 FROM gate_event g WHERE g.client_event_id = e.id)
       AND NOT EXISTS (SELECT 1 FROM gate_sync_issue i WHERE i.device_id = v_device AND i.kind = 'REVOKED_DEVICE'
                                                         AND i.detail->>'client_event_id' = e.id::text)
  ), kept AS (
    INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
    SELECT v_building, v_device, 'REVOKED_DEVICE', f.plate, f.direction, least(f.at, now()),
           jsonb_build_object('client_event_id', f.id)
      FROM fresh f ORDER BY f.at LIMIT greatest(v_room, 0)
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM fresh) - (SELECT count(*) FROM kept) INTO v_left;
  RETURN CASE WHEN v_left > 0 THEN 'full' ELSE 'ok' END;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION gate_quarantine(text, jsonb) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION gate_quarantine(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gate_quarantine(text, jsonb) TO app_rw;
