-- gate_facts read fields of record variables that stay unassigned when no row matches. Build each part as jsonb
-- inside its own query instead.
CREATE OR REPLACE FUNCTION gate_facts(p_plate text, p_request uuid, p_pass uuid, p_lock boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  b building%ROWTYPE;
  v_inside integer;
  v_company uuid;
  v_vehicle jsonb;
  v_request jsonb;
  v_pass jsonb;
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

  -- The request the guard named, else the latest approved one for this plate.
  SELECT jsonb_build_object(
           'id', r.id, 'plate', r.plate_norm, 'status', r.status, 'consumed', r.consumed_at IS NOT NULL,
           'admitUntil', coalesce(r.admit_until, '-infinity'::timestamptz))
    INTO v_request
    FROM access_request r
   WHERE r.building_id = app_building()
     AND ((p_request IS NOT NULL AND r.id = p_request)
          OR (p_request IS NULL AND r.plate_norm = p_plate AND r.status = 'APPROVED'))
   ORDER BY r.decided_at DESC NULLS LAST LIMIT 1;

  IF p_pass IS NOT NULL THEN
    SELECT jsonb_build_object(
             'id', p.id, 'status', p.status, 'validFrom', p.valid_from, 'validTo', p.valid_to,
             'entriesUsed', p.entries_used, 'maxEntries', p.max_entries,
             'companyActive', c.status = 'ACTIVE', 'plate', p.plate_norm)
      INTO v_pass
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
    'request', v_request,
    'pass', v_pass,
    'vehicle', v_vehicle
  );
END $$;

-- CREATE OR REPLACE keeps the owner and grants, but restate them so the file reads on its own.
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION gate_facts(text, uuid, uuid, boolean) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION gate_facts(text, uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION gate_facts(text, uuid, uuid, boolean) TO app_rw;
