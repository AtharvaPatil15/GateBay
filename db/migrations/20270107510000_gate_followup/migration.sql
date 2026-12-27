-- What the independent review of the gate replay (20270107500000) left open.

GRANT CREATE ON SCHEMA public TO app_definer;

-- 2. When an event arrives that completes a pair, the "no partner" issue of the event next to it has answered itself. It is
-- closed by the system, with an audit row. Called by gate_commit only, after it logged p_event, under its building lock.
CREATE FUNCTION gate_close_paired(p_event uuid, p_online boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  e gate_event%ROWTYPE;
  x gate_event%ROWTYPE;
  v_before gate_direction;
  v_after gate_direction;
  v_issue uuid;
BEGIN
  SELECT * INTO e FROM gate_event WHERE id = p_event AND building_id = app_building();
  -- The movements next to it on either side. They are its partner only when they go the other way.
  FOR x IN
    (SELECT * FROM gate_event g
      WHERE g.building_id = e.building_id AND g.plate_norm = e.plate_norm AND g.result IN ('ALLOWED', 'ALLOWED_FLAGGED', 'AUTO_CLOSED')
        AND (g.occurred_at, g.direction, g.client_event_id) < (e.occurred_at, e.direction, e.client_event_id)
      ORDER BY g.occurred_at DESC, g.direction DESC, g.client_event_id DESC LIMIT 1)
    UNION ALL
    (SELECT * FROM gate_event g
      WHERE g.building_id = e.building_id AND g.plate_norm = e.plate_norm AND g.result IN ('ALLOWED', 'ALLOWED_FLAGGED')
        AND (g.occurred_at, g.direction, g.client_event_id) > (e.occurred_at, e.direction, e.client_event_id)
      ORDER BY g.occurred_at, g.direction, g.client_event_id LIMIT 1)
  LOOP
    CONTINUE WHEN x.direction = e.direction;
    -- The other side of that movement must fit too: the same test gate_commit makes for a new event.
    SELECT g.direction INTO v_before FROM gate_event g
     WHERE g.building_id = x.building_id AND g.plate_norm = x.plate_norm AND g.result IN ('ALLOWED', 'ALLOWED_FLAGGED', 'AUTO_CLOSED')
       AND (g.occurred_at, g.direction, g.client_event_id) < (x.occurred_at, x.direction, x.client_event_id)
     ORDER BY g.occurred_at DESC, g.direction DESC, g.client_event_id DESC LIMIT 1;
    SELECT g.direction INTO v_after FROM gate_event g
     WHERE g.building_id = x.building_id AND g.plate_norm = x.plate_norm AND g.result IN ('ALLOWED', 'ALLOWED_FLAGGED')
       AND (g.occurred_at, g.direction, g.client_event_id) > (x.occurred_at, x.direction, x.client_event_id)
     ORDER BY g.occurred_at, g.direction, g.client_event_id LIMIT 1;
    CONTINUE WHEN coalesce(v_before = x.direction, x.direction = 'OUT') OR coalesce(v_after = x.direction, false);
    FOR v_issue IN
      UPDATE gate_sync_issue SET resolved_at = now()
       WHERE building_id = x.building_id AND plate_norm = x.plate_norm AND resolved_at IS NULL
         AND detail->>'client_event_id' = x.client_event_id::text
         AND (kind IN ('OUT_WITHOUT_IN', 'DUPLICATE_IN')
              -- An uncertain time stops mattering once something certainly came after it: seen online, or sent by the same
              -- phone, which sends in the order things happened.
              OR (kind = 'CLOCK_WRONG' AND (detail->>'uncertain')::boolean AND (p_online OR device_id = e.device_id)
                  AND (x.occurred_at, x.direction, x.client_event_id) < (e.occurred_at, e.direction, e.client_event_id)))
      RETURNING id
    LOOP
      INSERT INTO audit_log (building_id, actor_kind, action, subject_type, subject_id, detail)
      VALUES (x.building_id, 'SYSTEM', 'gate.sync_issue.resolved', 'gate_sync_issue', v_issue,
              jsonb_build_object('completed_by', e.id));
    END LOOP;
  END LOOP;
END $$;
ALTER FUNCTION gate_close_paired(uuid, boolean) OWNER TO app_definer;
REVOKE ALL ON FUNCTION gate_close_paired(uuid, boolean) FROM PUBLIC;

-- 1. An online event was stamped by the web process before it waited for the building, so two events could be logged in
-- the other order than they were handled in, and the last movement in the log then disagreed with who is inside.
--
-- 3. p_uncertain: the phone cannot say how wrong its clock was when it recorded this event (its page was reloaded since).
-- The event keeps the time it has, but is flagged and listed when it matters: it decides who is inside, or has no partner.
DROP FUNCTION gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean);
CREATE FUNCTION gate_commit(
  p_client_event uuid, p_gate uuid, p_device uuid, p_direction gate_direction, p_plate text, p_reason text,
  p_flagged boolean, p_basis_kind text, p_basis_id uuid, p_occurred_at timestamptz, p_offline boolean,
  p_uncertain boolean DEFAULT false)
RETURNS TABLE (out_status text, out_event_id uuid, out_flagged boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  b building%ROWTYPE;
  v_total integer;
  v_existing gate_event%ROWTYPE;
  v_inside vehicle_inside%ROWTYPE;
  v_event uuid;
  -- For a replay the flag is worked out here: what the caller saw was measured against the cars inside now.
  v_flagged boolean := coalesce(p_flagged, false) AND NOT coalesce(p_offline, false);
  v_company uuid;
  v_counted boolean := false;
  v_vehicle uuid;
  v_pass uuid;
  v_request uuid;
  v_ok boolean := true;
  v_why text := NULL;
  v_full boolean;
  v_company_over boolean := false;
  r_pass visitor_pass%ROWTYPE;
  r_req access_request%ROWTYPE;
  r_veh record;
  v_actor audit_actor_kind;
  v_replay boolean := coalesce(p_offline, false);
  v_at timestamptz;
  v_reason text := p_reason;
  -- When the claim is judged: now, or for a replay the time it happened. A phone cannot choose freely: the time is never
  -- later than now nor older than 72 hours, and an approval or pass must have existed by then (5 minutes of slack for a
  -- clock that is a little off) and must not have been revoked since.
  v_when timestamptz := now();
  v_slack interval := '5 minutes';
  v_clock boolean := false;
  v_uncertain boolean := false;
  v_late boolean := false;
  v_unpaired boolean := false;
  v_was_inside boolean := false;
  v_prev gate_direction;
  v_prev_id uuid;
  v_prev_at timestamptz;
  v_before gate_direction;
  v_prev_company uuid;
  v_prev_counted boolean;
  v_next gate_direction;
  r_reg record;
BEGIN
  IF app_role() NOT IN ('guard', 'building_manager') OR app_building() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_plate IS NULL OR p_plate !~ '^[A-Z0-9]{6,12}$' THEN RAISE EXCEPTION 'invalid plate'; END IF;

  SELECT * INTO v_existing FROM gate_event WHERE client_event_id = p_client_event AND building_id = app_building();
  IF FOUND THEN
    out_status := 'duplicate'; out_event_id := v_existing.id; out_flagged := v_existing.flagged; RETURN NEXT; RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM gate WHERE id = p_gate AND building_id = app_building()) THEN
    out_status := 'rejected_gate'; RETURN NEXT; RETURN;
  END IF;
  IF p_device IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM guard_device WHERE id = p_device AND building_id = app_building() AND revoked_at IS NULL) THEN
    out_status := 'rejected_device'; RETURN NEXT; RETURN;
  END IF;
  -- Only a registered gate device may replay events recorded without a network.
  IF v_replay AND p_device IS NULL THEN
    out_status := 'rejected_device'; RETURN NEXT; RETURN;
  END IF;
  IF NOT v_replay AND p_occurred_at > now() + interval '5 minutes' THEN
    out_status := 'rejected_future'; RETURN NEXT; RETURN;
  END IF;

  SELECT * INTO b FROM building WHERE id = app_building();
  SELECT inside_total INTO v_total FROM building_occupancy WHERE building_id = app_building() FOR UPDATE;
  v_actor := CASE WHEN p_device IS NULL THEN 'USER' ELSE 'DEVICE' END;

  -- The same event may have been sent twice at once: whoever waited for the lock looks again.
  SELECT * INTO v_existing FROM gate_event WHERE client_event_id = p_client_event AND building_id = app_building();
  IF FOUND THEN
    out_status := 'duplicate'; out_event_id := v_existing.id; out_flagged := v_existing.flagged; RETURN NEXT; RETURN;
  END IF;

  IF p_occurred_at < now() - interval '72 hours' THEN
    -- Nothing is logged, so a repeat is recognised by the issue it left the first time.
    IF NOT EXISTS (SELECT 1 FROM gate_sync_issue
                    WHERE building_id = app_building() AND kind = 'TOO_OLD' AND plate_norm = p_plate
                      AND detail->>'client_event_id' = p_client_event::text) THEN
      INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
      VALUES (app_building(), p_device, 'TOO_OLD', p_plate, p_direction, p_occurred_at, jsonb_build_object('client_event_id', p_client_event));
    END IF;
    out_status := 'rejected_old'; RETURN NEXT; RETURN;
  END IF;

  IF p_direction = 'IN' THEN
    IF NOT v_replay AND EXISTS (SELECT 1 FROM vehicle_inside WHERE building_id = app_building() AND plate_norm = p_plate) THEN
      out_status := 'rejected_already_inside'; RETURN NEXT; RETURN;
    END IF;
    IF p_reason NOT IN ('APPROVED_REQUEST', 'PASS_VALID', 'REG_ACTIVE_OK', 'REG_OVER_LIMIT_WARN', 'UNKNOWN_FLAG') THEN
      out_status := 'rejected_reason'; RETURN NEXT; RETURN;
    END IF;
  END IF;

  -- An online event happens now: after everything known about this car, read under the lock, so the log keeps the order in
  -- which events were handled. Whole milliseconds, because that is what the web app reads and pages by.
  v_at := date_trunc('milliseconds', clock_timestamp());
  SELECT greatest(v_at, date_trunc('milliseconds', max(e.occurred_at)) + interval '1 millisecond') INTO v_at FROM gate_event e
   WHERE e.building_id = app_building() AND e.plate_norm = p_plate AND e.result IN ('ALLOWED', 'ALLOWED_FLAGGED', 'AUTO_CLOSED');

  -- A replay has its own place in time. The log is ordered by time, then entry before exit, then event id, so the same
  -- events end the same way in whatever order they arrive.
  IF v_replay THEN
    -- Nothing happened later than now: a time in the future is trimmed, and such events keep their order.
    v_clock := p_occurred_at > now() + interval '5 minutes';
    IF p_occurred_at <= clock_timestamp() THEN v_at := p_occurred_at; END IF;
    v_when := v_at;
    SELECT e.direction, e.company_id, e.company_counted, e.client_event_id, e.occurred_at
      INTO v_prev, v_prev_company, v_prev_counted, v_prev_id, v_prev_at FROM gate_event e
     WHERE e.building_id = app_building() AND e.plate_norm = p_plate AND e.result IN ('ALLOWED', 'ALLOWED_FLAGGED', 'AUTO_CLOSED')
       AND (e.occurred_at, e.direction, e.client_event_id) < (v_at, p_direction, p_client_event)
     ORDER BY e.occurred_at DESC, e.direction DESC, e.client_event_id DESC LIMIT 1;
    -- An automatic close is a guess about an older stay, not something anybody saw, so it does not count as later.
    SELECT e.direction INTO v_next FROM gate_event e
     WHERE e.building_id = app_building() AND e.plate_norm = p_plate AND e.result IN ('ALLOWED', 'ALLOWED_FLAGGED')
       AND (e.occurred_at, e.direction, e.client_event_id) > (v_at, p_direction, p_client_event)
     ORDER BY e.occurred_at, e.direction, e.client_event_id LIMIT 1;
    -- Something later is already known: this event only completes the log. Who is inside does not change.
    v_late := v_next IS NOT NULL;
    -- Two entries or two exits in a row, or an exit with nothing before it: one movement is missing.
    v_unpaired := coalesce(v_prev = p_direction, p_direction = 'OUT') OR coalesce(v_next = p_direction, false);
  END IF;

  -- An exit ends the stay. So does a replayed entry of a car that is still listed: its exit was missed, and the stay
  -- starts again below. The building row is always locked first, so company rows can be taken in any order.
  IF NOT v_late THEN
    DELETE FROM vehicle_inside WHERE building_id = app_building() AND plate_norm = p_plate RETURNING * INTO v_inside;
    v_was_inside := FOUND;
    IF v_was_inside THEN
      UPDATE building_occupancy SET inside_total = greatest(inside_total - 1, 0) WHERE building_id = app_building();
      v_total := greatest(v_total - 1, 0);
      IF v_inside.company_counted THEN
        PERFORM 1 FROM company_occupancy WHERE company_id = v_inside.company_id FOR UPDATE;
        UPDATE company_occupancy SET inside_count = greatest(inside_count - 1, 0) WHERE company_id = v_inside.company_id;
      END IF;
    END IF;
  END IF;
  -- The limits describe the building now; they say nothing about a stay that is already over.
  v_full := NOT v_late AND b.total_bays > 0 AND v_total >= b.total_bays;

  IF v_replay AND p_uncertain AND NOT v_clock THEN
    v_uncertain := v_unpaired OR (NOT v_late AND (p_direction = 'IN' OR v_was_inside));
    -- Unless it takes back what the same phone's uncertain event just before it did: a car that came and left while the
    -- phone was offline leaves everybody as they were, whenever that was. gate_close_paired closes the first one's issue.
    IF v_uncertain AND NOT v_unpaired AND EXISTS (
         SELECT 1 FROM gate_sync_issue i
          WHERE i.building_id = app_building() AND i.plate_norm = p_plate AND i.resolved_at IS NULL AND i.kind = 'CLOCK_WRONG'
            AND (i.detail->>'uncertain')::boolean AND i.device_id = p_device AND i.detail->>'client_event_id' = v_prev_id::text) THEN
      SELECT e.direction INTO v_before FROM gate_event e
       WHERE e.building_id = app_building() AND e.plate_norm = p_plate AND e.result IN ('ALLOWED', 'ALLOWED_FLAGGED', 'AUTO_CLOSED')
         AND (e.occurred_at, e.direction, e.client_event_id) < (v_prev_at, v_prev, v_prev_id)
       ORDER BY e.occurred_at DESC, e.direction DESC, e.client_event_id DESC LIMIT 1;
      v_uncertain := coalesce(v_before = v_prev, v_prev = 'OUT');
    END IF;
  END IF;
  IF v_uncertain THEN
    v_flagged := true;
    INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
    VALUES (app_building(), p_device, 'CLOCK_WRONG', p_plate, p_direction, v_at,
            jsonb_build_object('client_event_id', p_client_event, 'uncertain', true));
  END IF;
  IF v_clock THEN
    v_flagged := true;
    INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
    VALUES (app_building(), p_device, 'CLOCK_WRONG', p_plate, p_direction, v_at,
            jsonb_build_object('client_event_id', p_client_event, 'phone_time', p_occurred_at));
  END IF;

  IF p_direction = 'OUT' THEN
    IF v_was_inside THEN
      v_company := v_inside.company_id; v_counted := v_inside.company_counted;
    ELSIF v_prev = 'IN' THEN
      v_company := v_prev_company; v_counted := v_prev_counted;
    END IF;
    IF (v_replay AND v_unpaired) OR (NOT v_replay AND NOT v_was_inside) THEN
      v_flagged := true;
      INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
      VALUES (app_building(), p_device, 'OUT_WITHOUT_IN', p_plate, 'OUT', v_at, jsonb_build_object('client_event_id', p_client_event));
    END IF;
    INSERT INTO gate_event (client_event_id, building_id, gate_id, device_id, guard_user_id, plate_norm, direction, result,
                            reason_code, flagged, occurred_at, company_id, company_counted)
    VALUES (p_client_event, app_building(), p_gate, p_device, app_user(), p_plate, 'OUT',
            CASE WHEN v_flagged THEN 'ALLOWED_FLAGGED' ELSE 'ALLOWED' END::gate_result, 'EXIT', v_flagged,
            v_at, v_company, v_counted)
    RETURNING id INTO v_event;
    PERFORM gate_close_paired(v_event, NOT v_replay);
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
    VALUES (app_building(), v_actor, coalesce(p_device, app_user()), 'gate.out', 'gate_event', v_event,
            jsonb_build_object('flagged', v_flagged, 'offline', v_replay, 'late', v_late));
    out_status := CASE WHEN v_flagged THEN 'accepted_flagged' ELSE 'accepted' END; out_event_id := v_event; out_flagged := v_flagged;
    RETURN NEXT; RETURN;
  END IF;

  -- IN from here.
  IF v_unpaired THEN
    v_flagged := true;
    INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
    VALUES (app_building(), p_device, 'DUPLICATE_IN', p_plate, 'IN', v_at, jsonb_build_object('client_event_id', p_client_event));
  END IF;

  IF EXISTS (SELECT 1 FROM blocklist_entry WHERE building_id = app_building() AND plate_norm = p_plate) THEN
    v_ok := false; v_why := 'rejected_blocklisted';
  ELSIF p_basis_kind = 'REQUEST' THEN
    SELECT * INTO r_req FROM access_request
     WHERE id = p_basis_id AND building_id = app_building() AND plate_norm = p_plate AND status = 'APPROVED'
       AND consumed_at IS NULL AND admit_until > v_when AND (NOT v_replay OR decided_at <= v_when + v_slack) FOR UPDATE;
    IF NOT FOUND OR p_reason <> 'APPROVED_REQUEST' THEN v_ok := false; v_why := 'rejected_basis';
    ELSE v_request := r_req.id; v_company := r_req.company_id; v_flagged := v_flagged OR v_full; END IF;
  ELSIF p_basis_kind = 'PASS' THEN
    SELECT p.* INTO r_pass FROM visitor_pass p JOIN company c ON c.id = p.company_id AND c.building_id = p.building_id
     WHERE p.id = p_basis_id AND p.building_id = app_building() AND c.status = 'ACTIVE'
       AND (p.status = 'ACTIVE' OR (v_replay AND p.status = 'EXPIRED')) AND (NOT v_replay OR p.created_at <= v_when + v_slack)
       AND p.valid_from <= v_when AND v_when < p.valid_to AND p.entries_used < p.max_entries
       AND (p.plate_norm IS NULL OR p.plate_norm = p_plate) FOR UPDATE OF p;
    IF NOT FOUND OR p_reason <> 'PASS_VALID' THEN v_ok := false; v_why := 'rejected_basis';
    ELSE v_pass := r_pass.id; v_company := r_pass.company_id; v_flagged := v_flagged OR v_full; END IF;
  ELSIF p_basis_kind = 'VEHICLE' THEN
    SELECT v.id, v.company_id, c.bay_limit, co.inside_count INTO r_veh
      FROM vehicle v JOIN company c ON c.id = v.company_id AND c.building_id = v.building_id
      JOIN company_occupancy co ON co.company_id = c.id
     WHERE v.id = p_basis_id AND v.building_id = app_building() AND v.plate_norm = p_plate AND v.active
       AND c.status = 'ACTIVE' AND (v.valid_until IS NULL OR v.valid_until >= (v_when AT TIME ZONE b.timezone)::date)
       FOR UPDATE OF co;
    IF NOT FOUND OR p_reason NOT IN ('REG_ACTIVE_OK', 'REG_OVER_LIMIT_WARN') THEN v_ok := false; v_why := 'rejected_basis';
    ELSE
      v_vehicle := r_veh.id; v_company := r_veh.company_id; v_counted := true;
      v_company_over := NOT v_late AND r_veh.inside_count >= r_veh.bay_limit;
      IF (v_company_over OR v_full) AND b.quota_mode = 'BLOCK' THEN v_ok := false; v_why := 'rejected_over_limit';
      ELSE
        v_flagged := v_flagged OR v_company_over OR v_full;
        IF v_replay THEN v_reason := CASE WHEN v_company_over OR v_full THEN 'REG_OVER_LIMIT_WARN' ELSE 'REG_ACTIVE_OK' END; END IF;
      END IF;
    END IF;
  ELSIF p_basis_kind IS NULL THEN
    -- An unknown plate admitted by policy.
    IF p_reason <> 'UNKNOWN_FLAG' OR b.unknown_policy <> 'ADMIT_AND_FLAG'
       OR EXISTS (SELECT 1 FROM vehicle WHERE building_id = app_building() AND plate_norm = p_plate AND (active OR v_replay)) THEN
      v_ok := false; v_why := 'rejected_basis';
    ELSIF v_full AND b.quota_mode = 'BLOCK' THEN v_ok := false; v_why := 'rejected_over_limit';
    ELSE v_flagged := true; END IF;
  ELSE
    v_ok := false; v_why := 'rejected_basis';
  END IF;

  IF NOT v_ok THEN
    IF NOT v_replay THEN
      out_status := v_why; RETURN NEXT; RETURN;
    END IF;
    -- Offline: the car is already inside. The claim is dropped and the plate speaks for itself, by the same rules as the
    -- decision engine: whose car it is, and why the gate would have asked. The manager is told unless it may enter.
    v_pass := NULL; v_request := NULL; v_vehicle := NULL; v_company := NULL; v_counted := false;
    SELECT v.id, v.company_id, v.active AND c.status = 'ACTIVE' AS active,
           coalesce(v.valid_until < (v_when AT TIME ZONE b.timezone)::date, false) AS expired,
           NOT v_late AND co.inside_count >= c.bay_limit AS over
      INTO r_reg
      FROM vehicle v JOIN company c ON c.id = v.company_id AND c.building_id = v.building_id
      JOIN company_occupancy co ON co.company_id = c.id
     WHERE v.building_id = app_building() AND v.plate_norm = p_plate
     ORDER BY v.active DESC, v.created_at DESC LIMIT 1;
    IF NOT FOUND THEN
      v_reason := CASE WHEN v_why = 'rejected_blocklisted' THEN 'BLOCKLISTED' ELSE 'UNKNOWN_FLAG' END;
    ELSE
      v_vehicle := r_reg.id; v_company := r_reg.company_id;
      -- A valid registration uses its company's bay whatever the limit says; an ended one has no bay to use.
      v_counted := r_reg.active AND NOT r_reg.expired;
      v_reason := CASE
        WHEN v_why = 'rejected_blocklisted' THEN 'BLOCKLISTED'
        WHEN NOT r_reg.active THEN 'REG_INACTIVE'
        WHEN r_reg.expired THEN 'REG_EXPIRED'
        WHEN (r_reg.over OR v_full) AND b.quota_mode = 'BLOCK' THEN 'REG_OVER_LIMIT_ASK'
        WHEN r_reg.over OR v_full THEN 'REG_OVER_LIMIT_WARN'
        ELSE 'REG_ACTIVE_OK' END;
      IF v_reason = 'REG_OVER_LIMIT_ASK' THEN v_why := 'rejected_over_limit'; END IF;
    END IF;
    IF v_reason <> 'REG_ACTIVE_OK' THEN v_flagged := true; END IF;
    IF v_reason NOT IN ('REG_ACTIVE_OK', 'REG_OVER_LIMIT_WARN') THEN
      INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
      VALUES (app_building(), p_device, 'OFFLINE_OVERRIDE', p_plate, 'IN', v_at,
              jsonb_build_object('client_event_id', p_client_event, 'why', v_why, 'reason', v_reason, 'claimed', p_reason));
    END IF;
  END IF;

  INSERT INTO gate_event (client_event_id, building_id, gate_id, device_id, guard_user_id, vehicle_id, visitor_pass_id,
                          access_request_id, plate_norm, direction, result, reason_code, flagged, occurred_at,
                          company_id, company_counted)
  VALUES (p_client_event, app_building(), p_gate, p_device, app_user(), v_vehicle, v_pass, v_request, p_plate, 'IN',
          CASE WHEN v_flagged THEN 'ALLOWED_FLAGGED' ELSE 'ALLOWED' END::gate_result, v_reason, v_flagged,
          v_at, v_company, v_counted)
  RETURNING id INTO v_event;
  PERFORM gate_close_paired(v_event, NOT v_replay);

  IF NOT v_late THEN
    INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, company_id, company_counted, since)
    VALUES (app_building(), p_plate, v_event, v_company, v_counted, v_at);
    UPDATE building_occupancy SET inside_total = inside_total + 1 WHERE building_id = app_building();
    IF v_counted THEN
      UPDATE company_occupancy SET inside_count = inside_count + 1 WHERE company_id = v_company;
    END IF;
  END IF;
  -- A stay that is already over used its approval or its pass entry all the same.
  IF v_request IS NOT NULL THEN
    UPDATE access_request SET consumed_at = now() WHERE id = v_request;
  END IF;
  IF v_pass IS NOT NULL THEN
    UPDATE visitor_pass SET entries_used = entries_used + 1,
           plate_norm = coalesce(plate_norm, p_plate),
           status = CASE WHEN entries_used + 1 >= max_entries THEN 'USED' ELSE status END
     WHERE id = v_pass;
  END IF;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (app_building(), v_actor, coalesce(p_device, app_user()), 'gate.in', 'gate_event', v_event,
          jsonb_build_object('reason', v_reason, 'flagged', v_flagged, 'offline', v_replay, 'late', v_late));

  out_status := CASE WHEN v_flagged THEN 'accepted_flagged' ELSE 'accepted' END; out_event_id := v_event; out_flagged := v_flagged;
  RETURN NEXT;
EXCEPTION WHEN unique_violation THEN
  -- Another building already used this client event id, or two requests raced on the same plate.
  out_status := 'rejected_conflict'; out_event_id := NULL; out_flagged := NULL; RETURN NEXT;
END $$;
ALTER FUNCTION gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean, boolean) OWNER TO app_definer;
REVOKE ALL ON FUNCTION gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean, boolean) TO app_rw;

REVOKE CREATE ON SCHEMA public FROM app_definer;
