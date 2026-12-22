-- Fixes from the automated review of the Stage 2 migration.

-- 1. An offline replay that overrides a rule (a blocklisted plate, a stale basis, a full building in BLOCK mode)
--    is still recorded, because the car is physically inside, but it now leaves a sync issue for the manager and
--    only a registered, non-revoked gate device may use that path.
ALTER TABLE gate_sync_issue DROP CONSTRAINT gate_sync_issue_kind_check;
ALTER TABLE gate_sync_issue ADD CONSTRAINT gate_sync_issue_kind_check
  CHECK (kind IN ('TOO_OLD', 'REVOKED_DEVICE', 'DUPLICATE_IN', 'OUT_WITHOUT_IN', 'OFFLINE_OVERRIDE'));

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
  v_flagged boolean := coalesce(p_flagged, false);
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
  IF coalesce(p_offline, false) AND p_device IS NULL THEN
    out_status := 'rejected_device'; RETURN NEXT; RETURN;
  END IF;
  IF p_occurred_at > now() + interval '5 minutes' THEN
    out_status := 'rejected_future'; RETURN NEXT; RETURN;
  END IF;
  IF p_occurred_at < now() - interval '72 hours' THEN
    INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
    VALUES (app_building(), p_device, 'TOO_OLD', p_plate, p_direction, p_occurred_at, jsonb_build_object('client_event_id', p_client_event));
    out_status := 'rejected_old'; RETURN NEXT; RETURN;
  END IF;

  SELECT * INTO b FROM building WHERE id = app_building();
  SELECT inside_total INTO v_total FROM building_occupancy WHERE building_id = app_building() FOR UPDATE;
  v_full := b.total_bays > 0 AND v_total >= b.total_bays;
  v_actor := CASE WHEN p_device IS NULL THEN 'USER' ELSE 'DEVICE' END;

  IF p_direction = 'OUT' THEN
    DELETE FROM vehicle_inside WHERE building_id = app_building() AND plate_norm = p_plate RETURNING * INTO v_inside;
    IF FOUND THEN
      UPDATE building_occupancy SET inside_total = greatest(inside_total - 1, 0) WHERE building_id = app_building();
      IF v_inside.company_counted THEN
        PERFORM 1 FROM company_occupancy WHERE company_id = v_inside.company_id FOR UPDATE;
        UPDATE company_occupancy SET inside_count = greatest(inside_count - 1, 0) WHERE company_id = v_inside.company_id;
      END IF;
      v_company := v_inside.company_id; v_counted := v_inside.company_counted;
    ELSE
      v_flagged := true;
      INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
      VALUES (app_building(), p_device, 'OUT_WITHOUT_IN', p_plate, 'OUT', p_occurred_at, jsonb_build_object('client_event_id', p_client_event));
    END IF;
    INSERT INTO gate_event (client_event_id, building_id, gate_id, device_id, guard_user_id, plate_norm, direction, result,
                            reason_code, flagged, occurred_at, company_id, company_counted)
    VALUES (p_client_event, app_building(), p_gate, p_device, app_user(), p_plate, 'OUT',
            CASE WHEN v_flagged THEN 'ALLOWED_FLAGGED' ELSE 'ALLOWED' END::gate_result, 'EXIT', v_flagged,
            p_occurred_at, v_company, v_counted)
    RETURNING id INTO v_event;
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
    VALUES (app_building(), v_actor, coalesce(p_device, app_user()), 'gate.out', 'gate_event', v_event,
            jsonb_build_object('flagged', v_flagged, 'offline', coalesce(p_offline, false)));
    out_status := CASE WHEN v_flagged THEN 'accepted_flagged' ELSE 'accepted' END; out_event_id := v_event; out_flagged := v_flagged;
    RETURN NEXT; RETURN;
  END IF;

  -- IN from here.
  IF EXISTS (SELECT 1 FROM vehicle_inside WHERE building_id = app_building() AND plate_norm = p_plate) THEN
    IF p_offline THEN
      INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
      VALUES (app_building(), p_device, 'DUPLICATE_IN', p_plate, 'IN', p_occurred_at, jsonb_build_object('client_event_id', p_client_event));
    END IF;
    out_status := 'rejected_already_inside'; RETURN NEXT; RETURN;
  END IF;

  IF p_reason NOT IN ('APPROVED_REQUEST', 'PASS_VALID', 'REG_ACTIVE_OK', 'REG_OVER_LIMIT_WARN', 'UNKNOWN_FLAG') THEN
    out_status := 'rejected_reason'; RETURN NEXT; RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM blocklist_entry WHERE building_id = app_building() AND plate_norm = p_plate) THEN
    v_ok := false; v_why := 'rejected_blocklisted';
  ELSIF p_basis_kind = 'REQUEST' THEN
    SELECT * INTO r_req FROM access_request
     WHERE id = p_basis_id AND building_id = app_building() AND plate_norm = p_plate AND status = 'APPROVED'
       AND consumed_at IS NULL AND admit_until > now() FOR UPDATE;
    IF NOT FOUND OR p_reason <> 'APPROVED_REQUEST' THEN v_ok := false; v_why := 'rejected_basis';
    ELSE v_request := r_req.id; v_company := r_req.company_id; v_flagged := v_flagged OR v_full; END IF;
  ELSIF p_basis_kind = 'PASS' THEN
    SELECT p.* INTO r_pass FROM visitor_pass p JOIN company c ON c.id = p.company_id AND c.building_id = p.building_id
     WHERE p.id = p_basis_id AND p.building_id = app_building() AND p.status = 'ACTIVE' AND c.status = 'ACTIVE'
       AND p.valid_from <= now() AND now() < p.valid_to AND p.entries_used < p.max_entries
       AND (p.plate_norm IS NULL OR p.plate_norm = p_plate) FOR UPDATE OF p;
    IF NOT FOUND OR p_reason <> 'PASS_VALID' THEN v_ok := false; v_why := 'rejected_basis';
    ELSE v_pass := r_pass.id; v_company := r_pass.company_id; v_flagged := v_flagged OR v_full; END IF;
  ELSIF p_basis_kind = 'VEHICLE' THEN
    SELECT v.id, v.company_id, c.bay_limit, co.inside_count INTO r_veh
      FROM vehicle v JOIN company c ON c.id = v.company_id AND c.building_id = v.building_id
      JOIN company_occupancy co ON co.company_id = c.id
     WHERE v.id = p_basis_id AND v.building_id = app_building() AND v.plate_norm = p_plate AND v.active
       AND c.status = 'ACTIVE' AND (v.valid_until IS NULL OR v.valid_until >= (now() AT TIME ZONE b.timezone)::date)
       FOR UPDATE OF co;
    IF NOT FOUND OR p_reason NOT IN ('REG_ACTIVE_OK', 'REG_OVER_LIMIT_WARN') THEN v_ok := false; v_why := 'rejected_basis';
    ELSE
      v_vehicle := r_veh.id; v_company := r_veh.company_id; v_counted := true;
      v_company_over := r_veh.inside_count >= r_veh.bay_limit;
      IF (v_company_over OR v_full) AND b.quota_mode = 'BLOCK' THEN v_ok := false; v_why := 'rejected_over_limit';
      ELSE v_flagged := v_flagged OR v_company_over OR v_full; END IF;
    END IF;
  ELSIF p_basis_kind IS NULL THEN
    -- An unknown plate admitted by policy.
    IF p_reason <> 'UNKNOWN_FLAG' OR b.unknown_policy <> 'ADMIT_AND_FLAG'
       OR EXISTS (SELECT 1 FROM vehicle WHERE building_id = app_building() AND plate_norm = p_plate AND active) THEN
      v_ok := false; v_why := 'rejected_basis';
    ELSIF v_full AND b.quota_mode = 'BLOCK' THEN v_ok := false; v_why := 'rejected_over_limit';
    ELSE v_flagged := true; END IF;
  ELSE
    v_ok := false; v_why := 'rejected_basis';
  END IF;

  IF NOT v_ok THEN
    IF NOT p_offline THEN
      out_status := v_why; RETURN NEXT; RETURN;
    END IF;
    -- Offline: the car is already inside. Record it as flagged, drop the basis, and tell the manager why.
    INSERT INTO gate_sync_issue (building_id, device_id, kind, plate_norm, direction, occurred_at, detail)
    VALUES (app_building(), p_device, 'OFFLINE_OVERRIDE', p_plate, 'IN', p_occurred_at,
            jsonb_build_object('client_event_id', p_client_event, 'why', v_why, 'claimed', p_reason));
    v_flagged := true; v_vehicle := NULL; v_pass := NULL; v_request := NULL; v_company := NULL; v_counted := false;
  END IF;

  INSERT INTO gate_event (client_event_id, building_id, gate_id, device_id, guard_user_id, vehicle_id, visitor_pass_id,
                          access_request_id, plate_norm, direction, result, reason_code, flagged, occurred_at,
                          company_id, company_counted)
  VALUES (p_client_event, app_building(), p_gate, p_device, app_user(), v_vehicle, v_pass, v_request, p_plate, 'IN',
          CASE WHEN v_flagged THEN 'ALLOWED_FLAGGED' ELSE 'ALLOWED' END::gate_result, p_reason, v_flagged,
          p_occurred_at, v_company, v_counted)
  RETURNING id INTO v_event;

  INSERT INTO vehicle_inside (building_id, plate_norm, gate_event_id, company_id, company_counted, since)
  VALUES (app_building(), p_plate, v_event, v_company, v_counted, p_occurred_at);
  UPDATE building_occupancy SET inside_total = inside_total + 1 WHERE building_id = app_building();
  IF v_counted THEN
    UPDATE company_occupancy SET inside_count = inside_count + 1 WHERE company_id = v_company;
  END IF;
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
          jsonb_build_object('reason', p_reason, 'flagged', v_flagged, 'offline', coalesce(p_offline, false)));

  out_status := CASE WHEN v_flagged THEN 'accepted_flagged' ELSE 'accepted' END; out_event_id := v_event; out_flagged := v_flagged;
  RETURN NEXT;
EXCEPTION WHEN unique_violation THEN
  -- Another building already used this client event id, or two requests raced on the same plate.
  out_status := 'rejected_conflict'; out_event_id := NULL; out_flagged := NULL; RETURN NEXT;
END $$;


-- 2. A manager resolves a sync issue through a function that stamps who and when, and audits it. Before, the
--    resolved_by column could be set to anyone and a resolved issue could be changed again.
DROP POLICY gate_sync_issue_resolve ON gate_sync_issue;
REVOKE UPDATE ON gate_sync_issue FROM app_rw;
GRANT UPDATE ON gate_sync_issue TO app_definer;
CREATE POLICY definer_update ON gate_sync_issue FOR UPDATE TO app_definer USING (true) WITH CHECK (true);

CREATE FUNCTION resolve_sync_issue(p_issue uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_role() IS DISTINCT FROM 'building_manager' OR app_building() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE gate_sync_issue SET resolved_at = now(), resolved_by = app_user()
   WHERE id = p_issue AND building_id = app_building() AND resolved_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id)
  VALUES (app_building(), 'USER', app_user(), 'gate.sync_issue.resolved', 'gate_sync_issue', p_issue);
  RETURN true;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean) OWNER TO app_definer;
ALTER FUNCTION resolve_sync_issue(uuid) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION resolve_sync_issue(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_sync_issue(uuid) TO app_rw;
REVOKE ALL ON FUNCTION gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean) TO app_rw;
