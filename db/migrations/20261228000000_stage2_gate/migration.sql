-- Stage 2: guard core (ADR-016). Occupancy counters, who is inside, sync issues, and the two definer functions
-- through which every gate event is written. The web role can no longer insert gate events directly.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------
-- Building-wide counter. It is the lock that serialises admissions: every IN and OUT takes it first, then at
-- most one company row, so two gates cannot deadlock.
CREATE TABLE building_occupancy (
  building_id   uuid PRIMARY KEY REFERENCES building (id) ON DELETE CASCADE,
  inside_total  integer NOT NULL DEFAULT 0 CHECK (inside_total >= 0),
  recomputed_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO building_occupancy (building_id) SELECT id FROM building;

-- Who is inside now. One row per plate; an IN inserts, an OUT deletes. The primary key makes a second IN for a
-- plate that is already inside impossible. gate_event stays append-only; this table is the current state.
CREATE TABLE vehicle_inside (
  building_id     uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  plate_norm      text NOT NULL CHECK (plate_norm ~ '^[A-Z0-9]{6,12}$'),
  gate_event_id   uuid NOT NULL,
  company_id      uuid,
  company_counted boolean NOT NULL DEFAULT false,
  since           timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (building_id, plate_norm),
  FOREIGN KEY (gate_event_id, building_id) REFERENCES gate_event (id, building_id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE SET NULL (company_id),
  CHECK (NOT company_counted OR company_id IS NOT NULL)
);
CREATE INDEX vehicle_inside_since_idx ON vehicle_inside (building_id, since);

-- Offline events that could not be admitted as sent, for the manager to review (PRD FR-13).
CREATE TABLE gate_sync_issue (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  device_id   uuid REFERENCES guard_device (id) ON DELETE SET NULL,
  kind        text NOT NULL CHECK (kind IN ('TOO_OLD', 'REVOKED_DEVICE', 'DUPLICATE_IN', 'OUT_WITHOUT_IN')),
  plate_norm  text CHECK (plate_norm ~ '^[A-Z0-9]{6,12}$'),
  direction   gate_direction,
  occurred_at timestamptz,
  detail      jsonb NOT NULL DEFAULT '{}' CHECK (octet_length(detail::text) <= 2000),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES "user" (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gate_sync_issue_open_idx ON gate_sync_issue (building_id, created_at DESC) WHERE resolved_at IS NULL;

-- gate_event: which company it belongs to (for the log filter) and whether it used that company's bays.
ALTER TABLE gate_event
  ADD COLUMN company_id uuid,
  ADD COLUMN company_counted boolean NOT NULL DEFAULT false,
  ADD FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE SET NULL (company_id),
  ADD CHECK (NOT company_counted OR company_id IS NOT NULL);
CREATE INDEX gate_event_company_idx ON gate_event (company_id, occurred_at DESC);
ALTER TABLE gate_event DROP CONSTRAINT gate_event_reason_code_check;
ALTER TABLE gate_event ADD CONSTRAINT gate_event_reason_code_check CHECK (reason_code IN (
  'BLOCKLISTED', 'APPROVED_REQUEST', 'PASS_VALID', 'REG_ACTIVE_OK', 'REG_OVER_LIMIT_WARN', 'REG_OVER_LIMIT_ASK',
  'REG_INACTIVE', 'REG_EXPIRED', 'UNKNOWN_ASK', 'UNKNOWN_FLAG', 'MANUAL_REFUSAL', 'EXIT', 'AUTO_CLOSE'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['building_occupancy', 'vehicle_inside', 'gate_sync_issue']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_updated_at', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Policies and privileges
-- ---------------------------------------------------------------------------------------------
-- The web role reads. Writes happen only inside the definer functions below.
CREATE POLICY building_occupancy_read ON building_occupancy FOR SELECT USING (app_in_building(building_id));
CREATE POLICY vehicle_inside_read ON vehicle_inside FOR SELECT
  USING (app_in_building(building_id)
         AND (app_role() IN ('building_manager', 'guard') OR (company_id IS NOT NULL AND app_company_ok(company_id))));
CREATE POLICY gate_sync_issue_read ON gate_sync_issue FOR SELECT
  USING (app_in_building(building_id) AND app_role() = 'building_manager');
CREATE POLICY gate_sync_issue_resolve ON gate_sync_issue FOR UPDATE
  USING (app_in_building(building_id) AND app_role() = 'building_manager')
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');

GRANT SELECT ON building_occupancy, vehicle_inside, gate_sync_issue TO app_rw;
GRANT UPDATE (resolved_at, resolved_by) ON gate_sync_issue TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON building_occupancy, vehicle_inside, gate_sync_issue TO app_worker;

-- gate_event is no longer writable by the web role: events come from gate_commit and gate_refuse only.
REVOKE INSERT ON gate_event FROM app_rw;
DROP POLICY gate_event_insert ON gate_event;

-- What the definer functions need. Policies are TO app_definer only, so they widen nothing for other roles.
GRANT SELECT ON building, gate, company, vehicle, blocklist_entry, company_occupancy, gate_event,
  building_occupancy, vehicle_inside TO app_definer;
GRANT INSERT ON gate_event, vehicle_inside, gate_sync_issue TO app_definer;
GRANT DELETE ON vehicle_inside TO app_definer;
GRANT UPDATE ON building_occupancy, company_occupancy, visitor_pass, access_request TO app_definer;
GRANT SELECT ON gate_sync_issue TO app_definer;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['building', 'gate', 'company', 'vehicle', 'blocklist_entry', 'company_occupancy', 'gate_event',
    'building_occupancy', 'vehicle_inside', 'gate_sync_issue']
  LOOP
    EXECUTE format('CREATE POLICY definer_read ON %I FOR SELECT TO app_definer USING (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['gate_event', 'vehicle_inside', 'gate_sync_issue']
  LOOP
    EXECUTE format('CREATE POLICY definer_insert ON %I FOR INSERT TO app_definer WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['building_occupancy', 'company_occupancy', 'visitor_pass', 'access_request']
  LOOP
    EXECUTE format('CREATE POLICY definer_update ON %I FOR UPDATE TO app_definer USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
CREATE POLICY definer_delete ON vehicle_inside FOR DELETE TO app_definer USING (true);
CREATE POLICY definer_insert ON building_occupancy FOR INSERT TO app_definer WITH CHECK (true);
GRANT INSERT ON building_occupancy TO app_definer;

-- A new building gets its counter (platform admin and seed create buildings).
CREATE FUNCTION building_create_occupancy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO building_occupancy (building_id) VALUES (NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER building_occupancy_init AFTER INSERT ON building FOR EACH ROW EXECUTE FUNCTION building_create_occupancy();

-- ---------------------------------------------------------------------------------------------
-- 3. gate_facts: everything the decision engine needs, in one round trip. With p_lock it first takes the
--    building counter and the vehicle's company counter, so the answer cannot go stale before gate_commit.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION gate_facts(p_plate text, p_request uuid, p_pass uuid, p_lock boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  b building%ROWTYPE;
  v_inside integer;
  veh record;
  req record;
  pas record;
  v_company_inside integer;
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

  SELECT v.id, v.active, v.valid_until, c.id AS company_id, c.status AS company_status, c.bay_limit
    INTO veh
    FROM vehicle v JOIN company c ON c.id = v.company_id AND c.building_id = v.building_id
   WHERE v.building_id = app_building() AND v.plate_norm = p_plate
   ORDER BY v.active DESC, v.created_at DESC LIMIT 1;
  IF FOUND THEN
    IF p_lock THEN
      SELECT inside_count INTO v_company_inside FROM company_occupancy WHERE company_id = veh.company_id FOR UPDATE;
    ELSE
      SELECT inside_count INTO v_company_inside FROM company_occupancy WHERE company_id = veh.company_id;
    END IF;
  END IF;

  SELECT r.id, r.plate_norm, r.status, r.consumed_at, r.admit_until INTO req
    FROM access_request r
   WHERE r.building_id = app_building() AND r.plate_norm = p_plate AND r.status = 'APPROVED'
     AND (p_request IS NULL OR r.id = p_request)
   ORDER BY r.decided_at DESC NULLS LAST LIMIT 1;
  IF NOT FOUND AND p_request IS NOT NULL THEN
    SELECT r.id, r.plate_norm, r.status, r.consumed_at, r.admit_until INTO req
      FROM access_request r WHERE r.building_id = app_building() AND r.id = p_request;
  END IF;

  IF p_pass IS NOT NULL THEN
    SELECT p.id, p.status, p.valid_from, p.valid_to, p.entries_used, p.max_entries, p.plate_norm, c.status AS company_status
      INTO pas
      FROM visitor_pass p JOIN company c ON c.id = p.company_id AND c.building_id = p.building_id
     WHERE p.building_id = app_building() AND p.id = p_pass;
  END IF;

  RETURN jsonb_build_object(
    'now', now(),
    'today', ((now() AT TIME ZONE b.timezone)::date)::text,
    'plate', p_plate,
    'settings', jsonb_build_object('totalBays', b.total_bays, 'quotaMode', b.quota_mode, 'unknownPolicy', b.unknown_policy),
    'buildingInside', v_inside,
    'blocklisted', EXISTS (SELECT 1 FROM blocklist_entry WHERE building_id = app_building() AND plate_norm = p_plate),
    'alreadyInside', EXISTS (SELECT 1 FROM vehicle_inside WHERE building_id = app_building() AND plate_norm = p_plate),
    'request', CASE WHEN req.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', req.id, 'plate', req.plate_norm, 'status', req.status, 'consumed', req.consumed_at IS NOT NULL,
      'admitUntil', COALESCE(req.admit_until, '-infinity'::timestamptz)) END,
    'pass', CASE WHEN pas.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', pas.id, 'status', pas.status, 'validFrom', pas.valid_from, 'validTo', pas.valid_to,
      'entriesUsed', pas.entries_used, 'maxEntries', pas.max_entries, 'companyActive', pas.company_status = 'ACTIVE',
      'plate', pas.plate_norm) END,
    'vehicle', CASE WHEN veh.id IS NULL THEN NULL ELSE jsonb_build_object(
      'id', veh.id, 'active', veh.active, 'validUntil', veh.valid_until,
      'company', jsonb_build_object('id', veh.company_id, 'status', veh.company_status, 'bayLimit', veh.bay_limit,
                                    'inside', v_company_inside)) END
  );
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. gate_commit: writes one IN or OUT. The caller names a basis; this function checks it again under the
--    locks, so a forged or stale claim cannot be admitted, and sets `flagged` itself (the caller can raise it,
--    never clear it). Idempotent on the client event id. p_offline events are recorded as flagged instead of
--    rejected when the basis no longer holds, because the car is already inside (PRD FR-13).
--    Returns a status: accepted, accepted_flagged, duplicate, or rejected_<why>.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION gate_commit(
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
       SELECT 1 FROM guard_device WHERE id = p_device AND building_id = app_building()) THEN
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
    -- Offline: the car is already inside. Record it as flagged and drop the basis.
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

-- ---------------------------------------------------------------------------------------------
-- 5. gate_refuse: a vehicle that did not enter. DENIED is the server's own record of a blocklist hit;
--    TURNED_AWAY is the guard refusing after an ASK, a decline, or by choice.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION gate_refuse(p_client_event uuid, p_gate uuid, p_device uuid, p_plate text, p_kind text, p_occurred_at timestamptz)
RETURNS TABLE (out_status text, out_event_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_event uuid; v_existing uuid;
BEGIN
  IF app_role() NOT IN ('guard', 'building_manager') OR app_building() IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_plate IS NULL OR p_plate !~ '^[A-Z0-9]{6,12}$' THEN RAISE EXCEPTION 'invalid plate'; END IF;
  IF p_kind NOT IN ('DENIED', 'TURNED_AWAY') THEN RAISE EXCEPTION 'invalid kind'; END IF;
  SELECT id INTO v_existing FROM gate_event WHERE client_event_id = p_client_event AND building_id = app_building();
  IF FOUND THEN out_status := 'duplicate'; out_event_id := v_existing; RETURN NEXT; RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM gate WHERE id = p_gate AND building_id = app_building()) THEN
    out_status := 'rejected_gate'; RETURN NEXT; RETURN;
  END IF;
  IF p_device IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM guard_device WHERE id = p_device AND building_id = app_building()) THEN
    out_status := 'rejected_device'; RETURN NEXT; RETURN;
  END IF;
  IF p_kind = 'DENIED' AND NOT EXISTS (
       SELECT 1 FROM blocklist_entry WHERE building_id = app_building() AND plate_norm = p_plate) THEN
    out_status := 'rejected_basis'; RETURN NEXT; RETURN;
  END IF;
  INSERT INTO gate_event (client_event_id, building_id, gate_id, device_id, guard_user_id, plate_norm, direction, result,
                          reason_code, flagged, occurred_at)
  VALUES (p_client_event, app_building(), p_gate, p_device, app_user(), p_plate, 'IN', p_kind::gate_result,
          CASE WHEN p_kind = 'DENIED' THEN 'BLOCKLISTED' ELSE 'MANUAL_REFUSAL' END, false,
          least(p_occurred_at, now()))
  RETURNING id INTO v_event;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (app_building(), CASE WHEN p_device IS NULL THEN 'USER' ELSE 'DEVICE' END::audit_actor_kind,
          coalesce(p_device, app_user()), CASE WHEN p_kind = 'DENIED' THEN 'gate.denied' ELSE 'gate.turned_away' END,
          'gate_event', v_event, '{}');
  out_status := 'accepted'; out_event_id := v_event; RETURN NEXT;
EXCEPTION WHEN unique_violation THEN
  out_status := 'rejected_conflict'; out_event_id := NULL; RETURN NEXT;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Ownership and execute rights. The functions run as app_definer; only app_rw may call them.
-- ---------------------------------------------------------------------------------------------
GRANT CREATE ON SCHEMA public TO app_definer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['building_create_occupancy()', 'gate_facts(text, uuid, uuid, boolean)',
    'gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean)',
    'gate_refuse(uuid, uuid, uuid, text, text, timestamptz)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['gate_facts(text, uuid, uuid, boolean)',
    'gate_commit(uuid, uuid, uuid, gate_direction, text, text, boolean, text, uuid, timestamptz, boolean)',
    'gate_refuse(uuid, uuid, uuid, text, text, timestamptz)']
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_rw', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
