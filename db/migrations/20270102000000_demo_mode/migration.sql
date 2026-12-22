-- Stage 5: demo mode. A visitor gets a private sandbox: one organisation, one building, seeded with synthetic data.
-- Everything that has no tenant context yet runs through SECURITY DEFINER functions (doc 03 section 3.3).

-- ---------------------------------------------------------------------------------------------
-- 1. What the definer role needs to build a sandbox. Policies are TO app_definer only.
-- ---------------------------------------------------------------------------------------------
GRANT SELECT, INSERT ON sandbox, organisation, building, gate, company, vehicle, guard_device TO app_definer;
GRANT SELECT ON notification, gate TO app_definer;
GRANT UPDATE (last_active_at, expires_at, updated_at) ON sandbox TO app_definer;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sandbox','organisation','building','gate','company','vehicle','guard_device']
  LOOP
    EXECUTE format('CREATE POLICY demo_definer_insert ON %I FOR INSERT TO app_definer WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['sandbox','organisation','building','gate','company','vehicle','guard_device','notification']
  LOOP
    EXECUTE format('CREATE POLICY demo_definer_read ON %I FOR SELECT TO app_definer USING (true)', t);
  END LOOP;
END $$;
CREATE POLICY demo_definer_update ON sandbox FOR UPDATE TO app_definer USING (true) WITH CHECK (true);

-- The audit retention role may remove the rows of a building that is gone, when told which (used for sandboxes).
CREATE POLICY audit_retention_gone_building ON audit_log FOR DELETE TO audit_retention
  USING (building_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM building b WHERE b.id = audit_log.building_id));

-- ---------------------------------------------------------------------------------------------
-- 2. demo_create_sandbox: caps checked under one advisory lock, then the whole world in one transaction.
--    p_world carries ids, names and the device key hash made by the app. Passwords are never set: sandbox people
--    cannot sign in with one; a session comes from the visit itself (auth_demo_session below).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION demo_create_sandbox(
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
  SELECT count(*) INTO n_all FROM sandbox WHERE hard_expires_at > now();
  IF n_all >= p_global_cap - (CASE WHEN p_invited THEN 0 ELSE p_reserve END) THEN
    outcome := 'global_cap'; out_sandbox := NULL; RETURN NEXT; RETURN;
  END IF;
  IF NOT p_invited THEN
    SELECT count(*) FILTER (WHERE hard_expires_at > now()),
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

-- ---------------------------------------------------------------------------------------------
-- 3. demo_target: from a live sandbox session, the person to switch to. The sandbox comes from the
--    session's own user, never from anything the caller sends. Also pushes the idle expiry forward.
--    With p_role NULL it only reports who the caller is (and touches the sandbox).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION demo_target(p_session uuid, p_role text)
RETURNS TABLE (user_id uuid, email text, building_id uuid, company_id uuid, device_id uuid, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE sid uuid;
BEGIN
  SELECT u.sandbox_id INTO sid
    FROM session s JOIN "user" u ON u.id = s.user_id
   WHERE s.id = p_session AND s.revoked_at IS NULL AND s.expires_at > now();
  IF sid IS NULL THEN RETURN; END IF;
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

-- ---------------------------------------------------------------------------------------------
-- 4. demo_outbox: the messages the sandbox's building would have sent (nothing is ever sent).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION demo_outbox(p_session uuid, p_limit int)
RETURNS TABLE (id uuid, created_at timestamptz, channel text, recipient_address text, template text,
               body_rendered text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT n.id, n.created_at, n.channel::text, n.recipient_address, n.template, n.body_rendered, n.status::text
    FROM session s
    JOIN "user" u ON u.id = s.user_id AND u.sandbox_id IS NOT NULL
    JOIN membership m ON m.user_id = u.id
    JOIN notification n ON n.building_id = m.building_id
   WHERE s.id = p_session AND s.revoked_at IS NULL AND s.expires_at > now()
   GROUP BY n.id
   ORDER BY n.created_at DESC
   LIMIT least(greatest(p_limit, 1), 100)
$$;

-- (The worker removes a deleted sandbox's audit rows over its own audit_retention connection, using the
-- audit_retention_gone_building policy above.)

GRANT CREATE ON SCHEMA public TO app_definer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'demo_create_sandbox(text, jsonb, boolean, int, int, int, int, int, int)',
    'demo_target(uuid, text)', 'demo_outbox(uuid, int)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_rw', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
