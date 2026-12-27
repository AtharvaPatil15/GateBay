-- Offline events that arrive late, twice, or from a phone with a wrong clock (bug hunt of 2026-12-27), and four smaller
-- fixes. A replaced function keeps its owner (app_definer) and its grants; one that is new says them.

-- A replayed event whose time was in the future. It is kept, with the time it arrived.
ALTER TABLE gate_sync_issue DROP CONSTRAINT gate_sync_issue_kind_check;
ALTER TABLE gate_sync_issue ADD CONSTRAINT gate_sync_issue_kind_check
  CHECK (kind IN ('TOO_OLD', 'REVOKED_DEVICE', 'DUPLICATE_IN', 'OUT_WITHOUT_IN', 'OFFLINE_OVERRIDE', 'CLOCK_WRONG'));

GRANT CREATE ON SCHEMA public TO app_definer;

-- 1. Whoever is inside must be right. An event replayed from a phone that was offline used to change the counters as if it
-- had just happened: a late exit removed a car that had come back, a late entry put back one that had left. Now the
-- movement with the latest time decides, and an older one is only added to the log. An event that has no partner (two
-- entries or two exits in a row) still leaves a sync issue, and a second entry is logged instead of dropped, because it
-- is the only trace of a car that left unseen and returned. Online events behave as before.
CREATE OR REPLACE FUNCTION gate_commit(
  p_client_event uuid, p_gate uuid, p_device uuid, p_direction gate_direction, p_plate text, p_reason text,
  p_flagged boolean, p_basis_kind text, p_basis_id uuid, p_occurred_at timestamptz, p_offline boolean)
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
  v_at timestamptz := p_occurred_at;
  v_reason text := p_reason;
  -- When the claim is judged: now, or for a replay the time it happened. A phone cannot choose freely: the time is never
  -- later than now nor older than 72 hours, and an approval or pass must have existed by then (5 minutes of slack for a
  -- clock that is a little off) and must not have been revoked since.
  v_when timestamptz := now();
  v_slack interval := '5 minutes';
  v_clock boolean := false;
  v_late boolean := false;
  v_unpaired boolean := false;
  v_was_inside boolean := false;
  v_prev gate_direction;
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

  -- A replay has its own place in time. The log is ordered by time, then entry before exit, then event id, so the same
  -- events end the same way in whatever order they arrive.
  IF v_replay THEN
    -- Nothing happened later than now. The clock is read under the lock, so events that are trimmed keep their order.
    v_clock := p_occurred_at > now() + interval '5 minutes';
    v_at := least(p_occurred_at, clock_timestamp());
    v_when := v_at;
    SELECT e.direction, e.company_id, e.company_counted INTO v_prev, v_prev_company, v_prev_counted FROM gate_event e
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

-- 2. Two companies approved the same plate: using the newer approval hid the older one. And a replay is judged at the time
-- it happened (p_at), with the same bounds as in gate_commit, which has the last word. Without p_at nothing changes.
DROP FUNCTION gate_facts(text, uuid, uuid, boolean);
CREATE FUNCTION gate_facts(p_plate text, p_request uuid, p_pass uuid, p_lock boolean, p_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  b building%ROWTYPE;
  v_inside integer;
  v_company uuid;
  v_vehicle jsonb;
  v_request jsonb;
  v_pass jsonb;
  v_when timestamptz := least(coalesce(p_at, now()), now());
BEGIN
  IF app_role() NOT IN ('guard', 'building_manager') OR app_building() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_plate IS NULL OR p_plate !~ '^[A-Z0-9]{6,12}$' THEN RAISE EXCEPTION 'invalid plate'; END IF;

  IF p_lock THEN
    SELECT inside_total INTO v_inside FROM building_occupancy WHERE building_id = app_building() FOR UPDATE;
  ELSE
    SELECT inside_total INTO v_inside FROM building_occupancy WHERE building_id = app_building();
  END IF;
  SELECT * INTO b FROM building WHERE id = app_building();
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown building'; END IF;

  -- The registered vehicle: an active one first, otherwise the latest inactive one.
  SELECT v.company_id INTO v_company
    FROM vehicle v
   WHERE v.building_id = app_building() AND v.plate_norm = p_plate
   ORDER BY v.active DESC, v.created_at DESC LIMIT 1;
  IF v_company IS NOT NULL AND p_lock THEN
    PERFORM 1 FROM company_occupancy WHERE company_id = v_company FOR UPDATE;
  END IF;
  SELECT jsonb_build_object(
           'id', v.id, 'active', v.active, 'validUntil', v.valid_until,
           'company', jsonb_build_object('id', c.id, 'status', c.status, 'bayLimit', c.bay_limit,
                                         'inside', co.inside_count))
    INTO v_vehicle
    FROM vehicle v
    JOIN company c ON c.id = v.company_id AND c.building_id = v.building_id
    JOIN company_occupancy co ON co.company_id = c.id
   WHERE v.building_id = app_building() AND v.plate_norm = p_plate
   ORDER BY v.active DESC, v.created_at DESC LIMIT 1;

  -- The request the guard named, else the latest approved one for this plate that can still be used: with approvals from
  -- two companies, using one must not hide the other.
  SELECT jsonb_build_object(
           'id', r.id, 'plate', r.plate_norm, 'status', r.status, 'consumed', r.consumed_at IS NOT NULL,
           'admitUntil', coalesce(r.admit_until, '-infinity'::timestamptz))
    INTO v_request
    FROM access_request r
   WHERE r.building_id = app_building()
     AND ((p_request IS NOT NULL AND r.id = p_request)
          OR (p_request IS NULL AND r.plate_norm = p_plate AND r.status = 'APPROVED'
              AND r.consumed_at IS NULL AND r.admit_until > v_when
              AND (p_at IS NULL OR r.decided_at <= v_when + interval '5 minutes')))
   ORDER BY r.decided_at DESC NULLS LAST LIMIT 1;

  IF p_pass IS NOT NULL THEN
    SELECT jsonb_build_object(
             'id', p.id,
             'status', CASE WHEN p_at IS NOT NULL AND p.status = 'EXPIRED' THEN 'ACTIVE' ELSE p.status END, -- the dates decide
             'validFrom', p.valid_from, 'validTo', p.valid_to,
             'entriesUsed', p.entries_used, 'maxEntries', p.max_entries,
             'companyActive', c.status = 'ACTIVE', 'plate', p.plate_norm)
      INTO v_pass
      FROM visitor_pass p JOIN company c ON c.id = p.company_id AND c.building_id = p.building_id
     WHERE p.building_id = app_building() AND p.id = p_pass;
  END IF;

  RETURN jsonb_build_object(
    'now', v_when,
    'today', ((v_when AT TIME ZONE b.timezone)::date)::text,
    'plate', p_plate,
    'settings', jsonb_build_object('totalBays', b.total_bays, 'quotaMode', b.quota_mode, 'unknownPolicy', b.unknown_policy),
    'buildingInside', v_inside,
    'blocklisted', EXISTS (SELECT 1 FROM blocklist_entry WHERE building_id = app_building() AND plate_norm = p_plate),
    'alreadyInside', EXISTS (SELECT 1 FROM vehicle_inside WHERE building_id = app_building() AND plate_norm = p_plate),
    'request', v_request,
    'pass', v_pass,
    'vehicle', v_vehicle
  );
END $$;
ALTER FUNCTION gate_facts(text, uuid, uuid, boolean, timestamptz) OWNER TO app_definer;
REVOKE ALL ON FUNCTION gate_facts(text, uuid, uuid, boolean, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gate_facts(text, uuid, uuid, boolean, timestamptz) TO app_rw;

-- 3. A request to a company without an active admin told nobody until the waiting time was over.
CREATE OR REPLACE FUNCTION request_create(p_plate text, p_company uuid, p_purpose text, p_recipients jsonb)
RETURNS TABLE (out_status text, out_id uuid, out_deadline timestamptz, out_hard_deadline timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  b building%ROWTYPE; r jsonb; v_id uuid; v_open access_request%ROWTYPE; v_asked boolean := false;
BEGIN
  IF app_building() IS NULL OR app_role() NOT IN ('guard', 'building_manager') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_plate !~ '^[A-Z0-9]{2,20}$' OR length(coalesce(p_purpose, '')) > 200 THEN
    out_status := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO b FROM building WHERE id = app_building();
  IF NOT EXISTS (SELECT 1 FROM company WHERE id = p_company AND building_id = b.id AND status = 'ACTIVE') THEN
    out_status := 'company_unavailable'; RETURN NEXT; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM blocklist_entry WHERE building_id = b.id AND plate_norm = p_plate) THEN
    out_status := 'blocklisted'; RETURN NEXT; RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM vehicle_inside WHERE building_id = b.id AND plate_norm = p_plate) THEN
    out_status := 'already_inside'; RETURN NEXT; RETURN;
  END IF;
  SELECT * INTO v_open FROM access_request
   WHERE building_id = b.id AND company_id = p_company AND plate_norm = p_plate AND status IN ('PENDING', 'ESCALATED');
  IF FOUND THEN
    out_status := 'duplicate'; out_id := v_open.id; out_deadline := v_open.deadline_at; out_hard_deadline := v_open.hard_deadline_at;
    RETURN NEXT; RETURN;
  END IF;

  INSERT INTO access_request (building_id, company_id, created_by_guard, plate_norm, purpose, deadline_at, hard_deadline_at)
  VALUES (b.id, p_company, app_user(), p_plate, nullif(trim(p_purpose), ''),
          now() + make_interval(mins => b.escalation_minutes), now() + make_interval(mins => b.hard_timeout_minutes))
  RETURNING id, deadline_at, hard_deadline_at INTO v_id, out_deadline, out_hard_deadline;

  FOR r IN SELECT * FROM jsonb_array_elements(coalesce(p_recipients, '[]'::jsonb)) LOOP
    IF request_may_answer((r->>'user_id')::uuid, b.id, p_company) THEN
      INSERT INTO approval_token (building_id, access_request_id, recipient_user_id, token_hash, channel, expires_at)
      VALUES (b.id, v_id, (r->>'user_id')::uuid, r->>'token_hash', 'EMAIL', out_hard_deadline + interval '1 hour');
      v_asked := true;
    END IF;
  END LOOP;
  -- Nobody at the company can be asked: waiting for them helps no one, so the worker's next run asks the manager.
  IF NOT v_asked THEN
    UPDATE access_request SET deadline_at = now() WHERE id = v_id RETURNING deadline_at INTO out_deadline;
  END IF;

  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (b.id, 'USER', app_user(), 'request.created', 'access_request', v_id, jsonb_build_object('company', p_company));
  out_status := 'created'; out_id := v_id; RETURN NEXT;
END $$;

-- 4. Deleting a company (or a building) takes the membership of its people with it. A disabled account left without any
-- place belongs to nobody, so a building manager may invite it again like one whose only place is here; before, its
-- address was blocked for good. The link still goes to the address itself, and the old password, links and sessions end.
CREATE OR REPLACE FUNCTION invite_user(p_email text, p_display_name text, p_role membership_role, p_building_id uuid,
                                       p_company_id uuid, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  IF app_role() = 'building_manager' THEN
    IF app_building() IS DISTINCT FROM p_building_id OR p_role NOT IN ('company_admin', 'guard') THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT u.id INTO v_user FROM "user" u
     WHERE u.email = lower(p_email) AND u.status IN ('INVITED', 'DISABLED') AND u.sandbox_id IS NULL
       FOR UPDATE;
    -- A statement of its own, so it sees what another invitation did while this one waited for the row. In one statement
    -- two managers could both see an account without a place. A new membership needs the row too, so none can slip in.
    IF v_user IS NOT NULL AND EXISTS (
         SELECT 1 FROM membership m WHERE m.user_id = v_user
          GROUP BY m.user_id
         HAVING count(*) > 1 OR NOT bool_and(m.building_id IS NOT DISTINCT FROM p_building_id
                                             AND m.role IN ('company_admin', 'guard'))) THEN
      v_user := NULL; -- not theirs to reuse: the INSERT below fails on the address
    END IF;
  ELSIF app_role() = 'platform_admin' THEN
    IF p_role <> 'building_manager' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_user IS NULL THEN
    v_user := gen_random_uuid();
    INSERT INTO "user" (id, email, display_name, status) VALUES (v_user, lower(p_email), p_display_name, 'INVITED');
    -- the check constraint and the composite key reject a company from another building or a wrong role shape
    INSERT INTO membership (user_id, building_id, company_id, role) VALUES (v_user, p_building_id, p_company_id, p_role);
  ELSE
    -- nothing of the old account may still open a door: no password, no link, no session
    UPDATE "user" SET display_name = p_display_name, status = 'INVITED', password_hash = NULL, mfa_enabled = false
     WHERE id = v_user;
    UPDATE membership SET company_id = p_company_id, role = p_role
     WHERE user_id = v_user AND building_id = p_building_id;
    IF NOT FOUND THEN
      INSERT INTO membership (user_id, building_id, company_id, role) VALUES (v_user, p_building_id, p_company_id, p_role);
    END IF;
    UPDATE auth_token SET used_at = now() WHERE user_id = v_user AND used_at IS NULL;
    UPDATE session SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  END IF;
  INSERT INTO auth_token (kind, token_hash, user_id, building_id, expires_at)
    VALUES ('INVITATION', p_token_hash, v_user, p_building_id, p_expires_at);
  RETURN v_user;
END $$;

-- 5. The request that waits in a new demo expired after half an hour. The building of a sandbox now lets a request wait
-- for two hours (its settings page says so); the web app raises that request itself, so it has its messages and links.
CREATE OR REPLACE FUNCTION demo_create_sandbox(p_bucket text, p_world jsonb, p_invited boolean, p_global_cap integer, p_reserve integer, p_per_bucket integer, p_per_bucket_hour integer, p_idle_hours integer, p_total_hours integer) RETURNS TABLE(outcome text, out_sandbox uuid)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  sid uuid := gen_random_uuid();
  v_org uuid := (p_world #>> '{organisation,id}')::uuid;
  v_building uuid := (p_world #>> '{building,id}')::uuid;
  n_all int; n_bucket int; n_hour int;
  g jsonb; c jsonb; u jsonb; v jsonb;
  v_story jsonb := coalesce(p_world -> 'story', '{}'::jsonb);
  v_device uuid; v_guard uuid; v_manager uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('demo_create_sandbox'));
  SELECT count(*) INTO n_all FROM sandbox; -- every row not yet deleted, so the cap bounds what is stored
  IF n_all >= p_global_cap - (CASE WHEN p_invited THEN 0 ELSE p_reserve END) THEN
    outcome := 'global_cap'; out_sandbox := NULL; RETURN NEXT; RETURN;
  END IF;
  IF NOT p_invited THEN
    SELECT count(*),
           count(*) FILTER (WHERE created_at > now() - interval '1 hour')
      INTO n_bucket, n_hour FROM sandbox WHERE created_ip_bucket = p_bucket;
    IF n_bucket >= p_per_bucket OR n_hour >= p_per_bucket_hour THEN
      outcome := 'bucket_cap'; out_sandbox := NULL; RETURN NEXT; RETURN;
    END IF;
  END IF;
  INSERT INTO sandbox (id, expires_at, hard_expires_at, created_ip_bucket)
  VALUES (sid, now() + make_interval(hours => p_idle_hours), now() + make_interval(hours => p_total_hours), p_bucket);
  INSERT INTO organisation (id, sandbox_id, name) VALUES (v_org, sid, p_world #>> '{organisation,name}');
  -- Requests stay open for two hours, as long as a sandbox nobody touches, so a visitor who comes back later still finds one.
  INSERT INTO building (id, organisation_id, name, total_bays, hard_timeout_minutes)
  VALUES (v_building, v_org, p_world #>> '{building,name}', (p_world #>> '{building,totalBays}')::int, 120);
  FOR g IN SELECT * FROM jsonb_array_elements(p_world -> 'gates') LOOP
    INSERT INTO gate (id, building_id, name) VALUES ((g ->> 'id')::uuid, v_building, g ->> 'name');
  END LOOP;
  FOR c IN SELECT * FROM jsonb_array_elements(p_world -> 'companies') LOOP
    INSERT INTO company (id, building_id, name, bay_limit, status)
    VALUES ((c ->> 'id')::uuid, v_building, c ->> 'name', (c ->> 'bayLimit')::int, (c ->> 'status')::company_status);
  END LOOP;
  FOR u IN SELECT * FROM jsonb_array_elements(p_world -> 'users') LOOP
    INSERT INTO "user" (id, sandbox_id, email, phone_e164, display_name, status, mfa_enabled)
    VALUES ((u ->> 'id')::uuid, sid, u ->> 'email', u ->> 'phone', u ->> 'displayName', 'ACTIVE', false);
    INSERT INTO membership (user_id, building_id, company_id, role)
    VALUES ((u ->> 'id')::uuid, v_building, NULLIF(u ->> 'companyId', '')::uuid, (u ->> 'role')::membership_role);
  END LOOP;
  FOR v IN SELECT * FROM jsonb_array_elements(p_world -> 'vehicles') LOOP
    INSERT INTO vehicle (id, building_id, company_id, plate_norm, owner_name, vehicle_type, active, valid_until)
    VALUES ((v ->> 'id')::uuid, v_building, (v ->> 'companyId')::uuid, v ->> 'plate', v ->> 'ownerName',
            (v ->> 'vehicleType')::vehicle_type, (v ->> 'active')::boolean, NULLIF(v ->> 'validUntil', '')::date);
  END LOOP;
  INSERT INTO guard_device (building_id, label, key_hmac)
  VALUES (v_building, 'Demo tablet', p_world ->> 'deviceKeyHmac') RETURNING id INTO v_device;

  -- The story: about two days of activity, so the building does not open empty. Times arrive as minutes before now.
  SELECT (e.x ->> 'id')::uuid INTO v_guard
    FROM jsonb_array_elements(p_world -> 'users') WITH ORDINALITY AS e(x, n) WHERE e.x ->> 'role' = 'guard' ORDER BY e.n LIMIT 1;
  SELECT (e.x ->> 'id')::uuid INTO v_manager
    FROM jsonb_array_elements(p_world -> 'users') AS e(x) WHERE e.x ->> 'role' = 'building_manager' LIMIT 1;
  INSERT INTO blocklist_entry (building_id, plate_norm, reason, added_by, created_at)
  SELECT v_building, s.plate, s.reason, v_manager, now() - make_interval(mins => s."minutesAgo")
    FROM jsonb_to_recordset(v_story -> 'blocklist') AS s(plate text, reason text, "minutesAgo" int);
  INSERT INTO visitor_pass (id, building_id, company_id, created_by, visitor_name, plate_norm, code_hmac, token_hash,
                            valid_from, valid_to, max_entries, entries_used, created_at)
  SELECT s.id, v_building, s."companyId", a.user_id, s."visitorName", s.plate, s."codeHmac", s."tokenHash",
         now() - make_interval(mins => s."fromMinutesAgo"), now() - make_interval(mins => s."toMinutesAgo"),
         s."maxEntries", s."entriesUsed", now() - make_interval(mins => s."fromMinutesAgo" + 30)
    FROM jsonb_to_recordset(v_story -> 'passes')
           AS s(id uuid, "companyId" uuid, "visitorName" text, plate text, "codeHmac" text, "tokenHash" text,
                "fromMinutesAgo" int, "toMinutesAgo" int, "maxEntries" int, "entriesUsed" int)
    LEFT JOIN membership a ON a.company_id = s."companyId" AND a.role = 'company_admin';
  INSERT INTO access_request (id, building_id, company_id, created_by_guard, plate_norm, purpose, status, created_at,
                              deadline_at, hard_deadline_at, decided_by, decided_channel, decided_at, admit_until, consumed_at)
  SELECT s.id, v_building, s."companyId", v_guard, s.plate, s.purpose, s.status, t.asked,
         t.asked + make_interval(mins => b.escalation_minutes), t.asked + make_interval(mins => b.hard_timeout_minutes),
         CASE WHEN s."decidedMinutesAgo" IS NOT NULL THEN a.user_id END,
         CASE WHEN s."decidedMinutesAgo" IS NOT NULL THEN 'INBOX'::decided_channel END,
         t.decided,
         CASE WHEN s.status = 'APPROVED' THEN t.decided + make_interval(mins => b.approval_window_minutes) END,
         now() - make_interval(mins => s."usedMinutesAgo")
    FROM jsonb_to_recordset(v_story -> 'requests')
           AS s(id uuid, "companyId" uuid, plate text, purpose text, status request_status, "minutesAgo" int,
                "decidedMinutesAgo" int, "usedMinutesAgo" int)
    CROSS JOIN LATERAL (SELECT now() - make_interval(mins => s."minutesAgo") AS asked,
                               now() - make_interval(mins => s."decidedMinutesAgo") AS decided) t
    JOIN building b ON b.id = v_building
    LEFT JOIN membership a ON a.company_id = s."companyId" AND a.role = 'company_admin';
  INSERT INTO gate_event (id, client_event_id, building_id, gate_id, device_id, guard_user_id, vehicle_id, visitor_pass_id,
                          access_request_id, plate_norm, direction, result, reason_code, flagged, occurred_at, created_at,
                          company_id, company_counted)
  SELECT s.id, gen_random_uuid(), v_building, s."gateId", v_device, v_guard, s."vehicleId", s."passId", s."requestId",
         s.plate, s.direction, s.result, s.reason, s.result = 'ALLOWED_FLAGGED', t.at, t.at, s."companyId", s.counted
    FROM jsonb_to_recordset(v_story -> 'events')
           AS s(id uuid, "gateId" uuid, "vehicleId" uuid, "passId" uuid, "requestId" uuid, plate text,
                direction gate_direction, result gate_result, reason text, "minutesAgo" int, "companyId" uuid, counted boolean)
    CROSS JOIN LATERAL (SELECT now() - make_interval(mins => s."minutesAgo") AS at) t;
  INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, company_id, company_counted, since)
  SELECT e.building_id, e.plate_norm, e.id, e.company_id, e.company_counted, e.occurred_at
    FROM jsonb_to_recordset(v_story -> 'events') AS s(id uuid, "stillInside" boolean)
    JOIN gate_event e ON e.id = s.id AND e.building_id = v_building
   WHERE s."stillInside";
  -- The counters are taken from the rows just written, so they cannot disagree with them.
  UPDATE building_occupancy SET inside_total = (SELECT count(*) FROM vehicle_inside WHERE building_id = v_building)
   WHERE building_id = v_building;
  UPDATE company_occupancy co
     SET inside_count = (SELECT count(*) FROM vehicle_inside i WHERE i.company_id = co.company_id AND i.company_counted)
   WHERE co.building_id = v_building;
  INSERT INTO audit_log (actor_kind, building_id, action, subject_type, subject_id, detail)
  VALUES ('SYSTEM', v_building, 'demo.sandbox_created', 'sandbox', sid, jsonb_build_object('invited', p_invited));
  outcome := 'ok'; out_sandbox := sid; RETURN NEXT;
END $$;

REVOKE CREATE ON SCHEMA public FROM app_definer;
