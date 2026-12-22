-- Review fixes for demo mode: the caps count every undeleted sandbox, and an expired sandbox stops working at once.
CREATE OR REPLACE FUNCTION demo_create_sandbox(
  p_bucket text, p_world jsonb, p_invited boolean,
  p_global_cap int, p_reserve int, p_per_bucket int, p_per_bucket_hour int,
  p_idle_hours int, p_total_hours int)
RETURNS TABLE (outcome text, out_sandbox uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  sid uuid := gen_random_uuid();
  v_org uuid := (p_world #>> '{organisation,id}')::uuid;
  v_building uuid := (p_world #>> '{building,id}')::uuid;
  n_all int; n_bucket int; n_hour int;
  g jsonb; c jsonb; u jsonb; v jsonb;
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
  INSERT INTO building (id, organisation_id, name, total_bays)
  VALUES (v_building, v_org, p_world #>> '{building,name}', (p_world #>> '{building,totalBays}')::int);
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
  VALUES (v_building, 'Demo tablet', p_world ->> 'deviceKeyHmac');
  INSERT INTO audit_log (actor_kind, building_id, action, subject_type, subject_id, detail)
  VALUES ('SYSTEM', v_building, 'demo.sandbox_created', 'sandbox', sid, jsonb_build_object('invited', p_invited));

  outcome := 'ok'; out_sandbox := sid; RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION demo_target(p_session uuid, p_role text)
RETURNS TABLE (user_id uuid, email text, building_id uuid, company_id uuid, device_id uuid, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE sid uuid;
BEGIN
  SELECT u.sandbox_id INTO sid
    FROM session s JOIN "user" u ON u.id = s.user_id
   WHERE s.id = p_session AND s.revoked_at IS NULL AND s.expires_at > now();
  IF sid IS NULL THEN RETURN; END IF;
  -- A sandbox past its idle or total limit is gone for the visitor even before the worker deletes it, and is never revived.
  IF NOT EXISTS (SELECT 1 FROM sandbox WHERE id = sid AND expires_at > now() AND hard_expires_at > now()) THEN RETURN; END IF;
  IF p_role IS NULL THEN
    UPDATE sandbox SET last_active_at = now(),
           expires_at = least(hard_expires_at, now() + interval '24 hours')
     WHERE id = sid AND last_active_at < now() - interval '5 minutes';
    RETURN QUERY SELECT NULL::uuid, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, 'sandbox'::text;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT u.id, u.email, m.building_id, m.company_id,
           CASE WHEN m.role = 'guard' THEN (SELECT d.id FROM guard_device d WHERE d.building_id = m.building_id
                                             AND d.revoked_at IS NULL ORDER BY d.created_at LIMIT 1) END,
           m.role::text
      FROM "user" u JOIN membership m ON m.user_id = u.id
     WHERE u.sandbox_id = sid AND m.role::text = p_role AND u.status = 'ACTIVE'
     ORDER BY u.created_at LIMIT 1;
END $$;

CREATE OR REPLACE FUNCTION demo_live_count() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM sandbox
$$;
