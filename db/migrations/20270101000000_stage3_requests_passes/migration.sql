-- Stage 3: access requests, approval tokens and visitor passes (ADR-017). Every state change is one function that
-- makes one conditional UPDATE; the web role cannot write these tables directly (ADR-015).

ALTER TABLE building ADD COLUMN approval_window_minutes integer NOT NULL DEFAULT 180
  CHECK (approval_window_minutes BETWEEN 15 AND 1440);
ALTER TYPE notification_status ADD VALUE IF NOT EXISTS 'CANCELLED';

GRANT INSERT ON access_request, visitor_pass TO app_definer;
GRANT INSERT, UPDATE ON approval_token TO app_definer;
CREATE POLICY s3_definer_insert ON access_request FOR INSERT TO app_definer WITH CHECK (true);
CREATE POLICY s3_definer_insert ON visitor_pass FOR INSERT TO app_definer WITH CHECK (true);
CREATE POLICY s3_definer_insert ON approval_token FOR INSERT TO app_definer WITH CHECK (true);
CREATE POLICY s3_definer_update ON approval_token FOR UPDATE TO app_definer USING (true) WITH CHECK (true);

-- Who may answer a request: an active company admin of that company, or an active manager of the building.
CREATE FUNCTION request_may_answer(p_user uuid, p_building uuid, p_company uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM membership m JOIN "user" u ON u.id = m.user_id
     WHERE m.user_id = p_user AND u.status = 'ACTIVE' AND m.building_id = p_building
       AND (m.role = 'building_manager' OR (m.role = 'company_admin' AND m.company_id = p_company)))
$$;

-- A guard raises a request for an unknown vehicle. The server hands over one token hash per recipient.
CREATE FUNCTION request_create(p_plate text, p_company uuid, p_purpose text, p_recipients jsonb)
RETURNS TABLE (out_status text, out_id uuid, out_deadline timestamptz, out_hard_deadline timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  b building%ROWTYPE; r jsonb; v_id uuid; v_open access_request%ROWTYPE;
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
    END IF;
  END LOOP;

  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (b.id, 'USER', app_user(), 'request.created', 'access_request', v_id, jsonb_build_object('company', p_company));
  out_status := 'created'; out_id := v_id; RETURN NEXT;
END $$;

-- The answer. With a token hash the caller is the link's recipient; otherwise it is the signed-in user.
-- One conditional UPDATE decides who wins; the token is marked used in the same transaction.
CREATE FUNCTION request_decide(p_request uuid, p_approve boolean, p_token_hash text)
RETURNS TABLE (out_status text, out_current text, out_request uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r access_request%ROWTYPE; t approval_token%ROWTYPE; b building%ROWTYPE;
  v_user uuid; v_chan decided_channel; v_n integer;
BEGIN
  IF p_token_hash IS NOT NULL THEN
    SELECT * INTO t FROM approval_token WHERE token_hash = p_token_hash;
    IF NOT FOUND THEN out_status := 'not_found'; RETURN NEXT; RETURN; END IF;
    SELECT * INTO r FROM access_request WHERE id = t.access_request_id AND building_id = t.building_id;
    out_request := r.id;
    IF t.used_at IS NOT NULL THEN out_status := 'closed'; out_current := r.status::text; RETURN NEXT; RETURN; END IF;
    IF t.expires_at <= now() THEN out_status := 'token_expired'; out_current := r.status::text; RETURN NEXT; RETURN; END IF;
    IF NOT request_may_answer(t.recipient_user_id, r.building_id, r.company_id) THEN
      out_status := 'forbidden'; RETURN NEXT; RETURN;
    END IF;
    v_user := t.recipient_user_id; v_chan := 'EMAIL_LINK';
  ELSE
    SELECT * INTO r FROM access_request WHERE id = p_request;
    IF NOT FOUND OR app_building() IS DISTINCT FROM r.building_id THEN
      out_status := 'not_found'; RETURN NEXT; RETURN;
    END IF;
    out_request := r.id;
    IF NOT (app_role() = 'building_manager' OR (app_role() = 'company_admin' AND app_company() = r.company_id)) THEN
      out_status := 'forbidden'; RETURN NEXT; RETURN;
    END IF;
    v_user := app_user(); v_chan := 'INBOX';
  END IF;

  SELECT * INTO b FROM building WHERE id = r.building_id;
  UPDATE access_request
     SET status = CASE WHEN p_approve THEN 'APPROVED' ELSE 'DECLINED' END::request_status,
         decided_by = v_user, decided_channel = v_chan, decided_at = now(),
         admit_until = CASE WHEN p_approve THEN now() + make_interval(mins => b.approval_window_minutes) END
   WHERE id = r.id AND status IN ('PENDING', 'ESCALATED') AND hard_deadline_at > now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    SELECT status::text INTO out_current FROM access_request WHERE id = r.id;
    out_status := 'closed'; RETURN NEXT; RETURN;
  END IF;
  IF p_token_hash IS NOT NULL THEN
    UPDATE approval_token SET used_at = now() WHERE id = t.id AND used_at IS NULL;
  END IF;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (r.building_id, 'USER', v_user, CASE WHEN p_approve THEN 'request.approved' ELSE 'request.declined' END,
          'access_request', r.id, jsonb_build_object('channel', v_chan));
  out_status := CASE WHEN p_approve THEN 'approved' ELSE 'declined' END;
  out_current := CASE WHEN p_approve THEN 'APPROVED' ELSE 'DECLINED' END;
  RETURN NEXT;
END $$;

CREATE FUNCTION request_cancel(p_request uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n integer;
BEGIN
  IF app_building() IS NULL OR app_role() NOT IN ('guard', 'building_manager') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE access_request SET status = 'CANCELLED'
   WHERE id = p_request AND building_id = app_building() AND status IN ('PENDING', 'ESCALATED');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id)
    VALUES (app_building(), 'USER', app_user(), 'request.cancelled', 'access_request', p_request);
  END IF;
  RETURN v_n = 1;
END $$;

CREATE FUNCTION request_revoke(p_request uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n integer;
BEGIN
  IF app_building() IS NULL OR app_role() <> 'building_manager' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE access_request SET status = 'REVOKED'
   WHERE id = p_request AND building_id = app_building() AND status = 'APPROVED' AND consumed_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id)
    VALUES (app_building(), 'USER', app_user(), 'request.revoked', 'access_request', p_request);
  END IF;
  RETURN v_n = 1;
END $$;

-- Visitor passes. The code and the token are made by the server; only their keyed hashes are stored.
CREATE FUNCTION pass_create(p_company uuid, p_name text, p_phone text, p_email text, p_plate text,
                            p_from timestamptz, p_to timestamptz, p_max integer, p_code_hmac text, p_token_hash text)
RETURNS TABLE (out_status text, out_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF app_building() IS NULL OR NOT (app_role() = 'building_manager' OR (app_role() = 'company_admin' AND app_company() = p_company)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF length(trim(coalesce(p_name, ''))) NOT BETWEEN 1 AND 80 OR p_to <= p_from OR p_to > p_from + interval '31 days'
     OR p_to <= now() OR p_max NOT BETWEEN 1 AND 50
     OR (p_plate IS NOT NULL AND p_plate !~ '^[A-Z0-9]{2,20}$') THEN
    out_status := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM company WHERE id = p_company AND building_id = app_building() AND status = 'ACTIVE') THEN
    out_status := 'company_unavailable'; RETURN NEXT; RETURN;
  END IF;
  BEGIN
    INSERT INTO visitor_pass (building_id, company_id, created_by, visitor_name, visitor_phone, visitor_email, plate_norm,
                              code_hmac, token_hash, valid_from, valid_to, max_entries)
    VALUES (app_building(), p_company, app_user(), trim(p_name), nullif(p_phone, ''), nullif(p_email, ''), p_plate,
            p_code_hmac, p_token_hash, p_from, p_to, p_max)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    out_status := 'code_taken'; RETURN NEXT; RETURN;
  END;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (app_building(), 'USER', app_user(), 'pass.created', 'visitor_pass', v_id, jsonb_build_object('company', p_company));
  out_status := 'created'; out_id := v_id; RETURN NEXT;
END $$;

CREATE FUNCTION pass_revoke(p_pass uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n integer; v_company uuid;
BEGIN
  SELECT company_id INTO v_company FROM visitor_pass WHERE id = p_pass AND building_id = app_building();
  IF app_building() IS NULL OR NOT (app_role() = 'building_manager' OR (app_role() = 'company_admin' AND app_company() = v_company)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE visitor_pass SET status = 'REVOKED' WHERE id = p_pass AND building_id = app_building() AND status = 'ACTIVE';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id)
    VALUES (app_building(), 'USER', app_user(), 'pass.revoked', 'visitor_pass', p_pass);
  END IF;
  RETURN v_n = 1;
END $$;

-- A guard types the six-digit code: this finds the active pass of the guard's building that carries it.
CREATE FUNCTION pass_resolve_code(p_code_hmac text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF app_building() IS NULL OR app_role() NOT IN ('guard', 'building_manager') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT id INTO v_id FROM visitor_pass WHERE building_id = app_building() AND code_hmac = p_code_hmac AND status = 'ACTIVE';
  RETURN v_id;
END $$;

-- The public pass page: what the visitor needs to show, and nothing about other people.
CREATE FUNCTION pass_public(p_token_hash text)
RETURNS TABLE (visitor_name text, plate_norm text, valid_from timestamptz, valid_to timestamptz, max_entries integer,
               entries_used integer, status pass_status, company_name text, building_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.visitor_name, p.plate_norm, p.valid_from, p.valid_to, p.max_entries, p.entries_used, p.status, c.name, b.name
    FROM visitor_pass p JOIN company c ON c.id = p.company_id AND c.building_id = p.building_id
    JOIN building b ON b.id = p.building_id
   WHERE p.token_hash = p_token_hash
$$;

-- The public approval page: the request in words, and whether this link can still answer it. Changes nothing.
CREATE FUNCTION approval_public(p_token_hash text)
RETURNS TABLE (plate_norm text, purpose text, company_name text, building_name text, status request_status,
               deadline_at timestamptz, hard_deadline_at timestamptz, token_used boolean, token_expired boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.plate_norm, r.purpose, c.name, b.name, r.status, r.deadline_at, r.hard_deadline_at,
         t.used_at IS NOT NULL, t.expires_at <= now()
    FROM approval_token t JOIN access_request r ON r.id = t.access_request_id AND r.building_id = t.building_id
    JOIN company c ON c.id = r.company_id AND c.building_id = r.building_id
    JOIN building b ON b.id = r.building_id
   WHERE t.token_hash = p_token_hash
$$;

GRANT CREATE ON SCHEMA public TO app_definer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['request_may_answer(uuid, uuid, uuid)', 'request_create(text, uuid, text, jsonb)',
    'request_decide(uuid, boolean, text)', 'request_cancel(uuid)', 'request_revoke(uuid)',
    'pass_create(uuid, text, text, text, text, timestamptz, timestamptz, integer, text, text)', 'pass_revoke(uuid)',
    'pass_resolve_code(text)', 'pass_public(text)', 'approval_public(text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_rw', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE EXECUTE ON FUNCTION request_may_answer(uuid, uuid, uuid) FROM app_rw;
