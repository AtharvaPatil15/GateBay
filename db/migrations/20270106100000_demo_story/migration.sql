-- The demo as a story. 1. "Company admin" opens the company the visitor asked, not an arbitrary one. 2. A new sandbox
-- starts with two days of activity (packages/seed/src/story.ts) instead of an empty building.

-- The sandbox builder may add blocklist entries, in a sandbox building only.
GRANT INSERT ON blocklist_entry TO app_definer;
CREATE POLICY demo_definer_insert ON blocklist_entry FOR INSERT TO app_definer
  WITH CHECK (EXISTS (SELECT 1 FROM building b JOIN organisation o ON o.id = b.organisation_id
                       WHERE b.id = blocklist_entry.building_id AND o.sandbox_id IS NOT NULL));

-- CREATE OR REPLACE keeps the owner (app_definer) and the grants of both functions.
GRANT CREATE ON SCHEMA public TO app_definer;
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

CREATE OR REPLACE FUNCTION demo_target(p_session uuid, p_role text) RETURNS TABLE(user_id uuid, email text, building_id uuid, company_id uuid, device_id uuid, role text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE sid uuid; v_company uuid;
BEGIN
  SELECT u.sandbox_id INTO sid
    FROM session s JOIN "user" u ON u.id = s.user_id
   WHERE s.id = p_session AND s.revoked_at IS NULL AND s.expires_at > now();
  IF sid IS NULL THEN RETURN; END IF;
  -- Past its idle or total limit: gone for the visitor even before the worker deletes it, and never revived.
  IF NOT EXISTS (SELECT 1 FROM sandbox WHERE id = sid AND expires_at > now() AND hard_expires_at > now()) THEN
    IF p_role IS NULL THEN
      RETURN QUERY SELECT NULL::uuid, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, 'expired'::text;
    END IF;
    RETURN;
  END IF;
  IF p_role IS NULL THEN
    UPDATE sandbox SET last_active_at = now(),
           expires_at = least(hard_expires_at, now() + interval '24 hours')
     WHERE id = sid AND last_active_at < now() - interval '5 minutes';
    RETURN QUERY SELECT NULL::uuid, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, 'sandbox'::text;
    RETURN;
  END IF;
  IF p_role = 'company_admin' THEN
    -- The company that was asked last: first one still waiting for an answer, then the latest request of any kind,
    -- then the first company by name. Everyone in a sandbox is created at the same moment, so created_at decides nothing.
    SELECT c.id INTO v_company
      FROM organisation o JOIN building b ON b.organisation_id = o.id JOIN company c ON c.building_id = b.id
      LEFT JOIN LATERAL (
        SELECT r.created_at, (r.status IN ('PENDING', 'ESCALATED') AND r.hard_deadline_at > now()) AS waiting
          FROM access_request r WHERE r.company_id = c.id
         ORDER BY waiting DESC, r.created_at DESC LIMIT 1) q ON true
     WHERE o.sandbox_id = sid AND c.status = 'ACTIVE'
     ORDER BY coalesce(q.waiting, false) DESC, q.created_at DESC NULLS LAST, c.name
     LIMIT 1;
  END IF;
  RETURN QUERY
    SELECT u.id, u.email, m.building_id, m.company_id,
           CASE WHEN m.role = 'guard' THEN (SELECT d.id FROM guard_device d WHERE d.building_id = m.building_id
                                             AND d.revoked_at IS NULL ORDER BY d.created_at LIMIT 1) END,
           m.role::text
      FROM "user" u JOIN membership m ON m.user_id = u.id
     WHERE u.sandbox_id = sid AND m.role::text = p_role AND u.status = 'ACTIVE'
     ORDER BY CASE WHEN m.role = 'company_admin' AND m.company_id = v_company THEN 0 ELSE 1 END, u.created_at, u.id
     LIMIT 1;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
