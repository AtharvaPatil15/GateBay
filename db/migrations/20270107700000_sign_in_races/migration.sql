-- 1. A sign-in that is under way when the account changes. A password reset, disabling a person and inviting an account
-- again all end its sessions, but a code step opened before could still be finished afterwards, and a change that landed
-- between the account lookup and the new session left that session open.

-- Closing the code steps hangs on the account itself, not on the functions that change it, so none of them (nor a later
-- one) can forget it.
CREATE FUNCTION user_close_code_steps() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE otp_challenge SET used_at = now() WHERE user_id = NEW.id AND used_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER user_close_code_steps AFTER UPDATE OF password_hash, status ON "user" FOR EACH ROW
  WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash OR OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION user_close_code_steps();

-- Is this still the account the password was checked for? Locks its row until the caller's transaction ends: a change
-- under way is waited for and then seen, and a later one waits, and then ends what the caller made. Only an account in a
-- demo sandbox may have no password. Used inside the two functions below; the web role cannot call it.
CREATE FUNCTION account_unchanged(p_password_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM "user"
    WHERE id = app_user() AND status = 'ACTIVE' AND password_hash IS NOT DISTINCT FROM p_password_hash
      AND (password_hash IS NOT NULL OR sandbox_id IS NOT NULL)
    FOR SHARE;
  RETURN FOUND;
END $$;

-- The only way to a session. False when the account, the role or the tablet it was meant for changed in the meantime.
CREATE FUNCTION session_open(p_password_hash text, p_role membership_role, p_building uuid, p_device uuid, p_mfa boolean,
                             p_token_hash text, p_expires_at timestamptz, p_proof_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT account_unchanged(p_password_hash) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM membership WHERE user_id = app_user() AND role = p_role
                                            AND building_id IS NOT DISTINCT FROM p_building) THEN
    RETURN false;
  END IF;
  IF p_device IS NOT NULL THEN
    PERFORM 1 FROM guard_device WHERE id = p_device AND building_id = p_building AND revoked_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
  END IF;
  -- only a gate phone's session is tied to a browser key
  INSERT INTO session (user_id, device_id, active_building_id, token_hash, mfa_passed, expires_at, proof_key)
  VALUES (app_user(), p_device, p_building, p_token_hash, p_mfa, p_expires_at,
          CASE WHEN p_device IS NOT NULL THEN p_proof_key END);
  RETURN true;
END $$;

-- The only way to a code step. False as above.
CREATE FUNCTION code_step_open(p_id uuid, p_password_hash text, p_code_hash text, p_expires_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT account_unchanged(p_password_hash) THEN RETURN false; END IF;
  INSERT INTO otp_challenge (id, user_id, code_hash, expires_at) VALUES (p_id, app_user(), p_code_hash, p_expires_at);
  RETURN true;
END $$;

-- A right code also returns the password hash of that moment. An open code step means the password has not changed since
-- it was checked, so this is the hash the session has to be opened with. A new result column needs a new function.
DROP FUNCTION otp_attempt(uuid, text);
CREATE FUNCTION otp_attempt(p_challenge uuid, p_code_hash text)
RETURNS TABLE (out_user_id uuid, out_outcome text, out_password_hash text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r otp_challenge%ROWTYPE;
BEGIN
  UPDATE otp_challenge SET attempts = attempts + 1
   WHERE id = p_challenge AND used_at IS NULL AND expires_at > now() AND attempts < 5
   RETURNING * INTO r;
  IF NOT FOUND THEN
    out_outcome := CASE WHEN EXISTS (SELECT 1 FROM otp_challenge WHERE id = p_challenge) THEN 'closed' ELSE 'unknown' END;
    RETURN NEXT; RETURN;
  END IF;
  IF r.code_hash = p_code_hash THEN
    UPDATE otp_challenge SET used_at = now() WHERE id = p_challenge AND used_at IS NULL;
    out_user_id := r.user_id; out_outcome := 'ok';
    SELECT password_hash INTO out_password_hash FROM "user" WHERE id = r.user_id;
  ELSE
    out_outcome := CASE WHEN r.attempts >= 5 THEN 'locked' ELSE 'bad_code' END;
  END IF;
  -- at most five rows per code, because a locked code never gets here
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (audit_home_building(r.user_id), 'USER', r.user_id,
          CASE WHEN out_outcome = 'ok' THEN 'auth.code_accepted' ELSE 'auth.code_failed' END,
          'user', r.user_id, jsonb_build_object('outcome', out_outcome));
  RETURN NEXT;
END $$;

GRANT INSERT ON session, otp_challenge TO app_definer;
CREATE POLICY definer_insert ON session FOR INSERT TO app_definer WITH CHECK (true);
CREATE POLICY definer_insert ON otp_challenge FOR INSERT TO app_definer WITH CHECK (true);
REVOKE INSERT ON session FROM app_rw;
REVOKE INSERT, UPDATE, DELETE ON otp_challenge FROM app_rw; -- a closed code step must stay closed

-- Ownership transfer needs CREATE on the schema for the new owner. Held only for this step.
GRANT CREATE ON SCHEMA public TO app_definer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['user_close_code_steps()', 'account_unchanged(text)',
    'session_open(text, membership_role, uuid, uuid, boolean, text, timestamptz, text)',
    'code_step_open(uuid, text, text, timestamptz)', 'otp_attempt(uuid, text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
GRANT EXECUTE ON FUNCTION session_open(text, membership_role, uuid, uuid, boolean, text, timestamptz, text),
  code_step_open(uuid, text, text, timestamptz), otp_attempt(uuid, text) TO app_rw;

-- 2. Every reset request cancelled the link before it, so a stranger who kept asking kept killing the owner's fresh link.
-- Asking needs no sign-in, so it must never cancel anything: a link ends after its hour, or when any of them is used. The
-- limit on requests for each email bounds how many there can be.
CREATE OR REPLACE FUNCTION create_password_reset(p_email text, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  SELECT id INTO v_user FROM "user" WHERE email = lower(p_email) AND status = 'ACTIVE' AND password_hash IS NOT NULL;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  INSERT INTO auth_token (kind, token_hash, user_id, expires_at) VALUES ('PASSWORD_RESET', p_token_hash, v_user, p_expires_at);
  RETURN v_user;
END $$;

-- Using one link ends all the others. The account is locked first, so two links used at the same moment take turns and the
-- second finds itself used.
CREATE OR REPLACE FUNCTION reset_password(p_token_hash text, p_password_hash text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid; v_n integer;
BEGIN
  SELECT u.id INTO v_user FROM auth_token t JOIN "user" u ON u.id = t.user_id
   WHERE t.token_hash = p_token_hash AND t.kind = 'PASSWORD_RESET' AND t.used_at IS NULL AND t.expires_at > now()
     FOR NO KEY UPDATE OF u;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  UPDATE auth_token SET used_at = now() WHERE token_hash = p_token_hash AND used_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE "user" SET password_hash = p_password_hash WHERE id = v_user AND status = 'ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'reset_not_usable'; END IF;
  UPDATE auth_token SET used_at = now() WHERE user_id = v_user AND kind = 'PASSWORD_RESET' AND used_at IS NULL;
  UPDATE session SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (audit_home_building(v_user), 'USER', v_user, 'auth.password_reset', 'user', v_user,
          jsonb_build_object('sessions_ended', v_n));
  RETURN v_user;
END $$;

-- 3. A pass can be made for any address, so with the text given by the caller a bug in the web app could send a message of
-- its choosing. The text is now written here, from the pass. The caller gives only the visitor's link, because the
-- database keeps no more than the hash of its token and does not know the address of the site.
--
-- What a person typed goes in with care: from the name only the first word, without the marks that would make a mail
-- program show it as a link; line breaks in any name become spaces, so the first line stays the subject; and a time zone
-- that is not a plain zone name (Postgres accepts more) falls back to India, as on the screens.
DROP FUNCTION queue_pass_message(uuid, text, text);
CREATE FUNCTION queue_pass_message(p_pass uuid, p_link text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  p visitor_pass%ROWTYPE; v_n integer := 0;
  v_first text; v_company text; v_building text; v_zone text; v_from text; v_to text; v_subject text;
BEGIN
  SELECT * INTO p FROM visitor_pass WHERE id = p_pass FOR UPDATE;
  IF p.id IS NULL OR app_building() IS DISTINCT FROM p.building_id
     OR NOT coalesce(app_role() = 'building_manager'
                     OR (app_role() = 'company_admin' AND app_company() = p.company_id), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF (length(p_link) <= 300 AND p_link ~ '^https?://[A-Za-z0-9._-]+(:[0-9]{1,5})?/p/[A-Za-z0-9_-]+$'
      AND encode(sha256(convert_to(substring(p_link FROM '[^/]+$'), 'UTF8')), 'hex') = p.token_hash) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid link' USING ERRCODE = 'check_violation';
  END IF;
  IF p.status <> 'ACTIVE'
     OR EXISTS (SELECT 1 FROM notification WHERE visitor_pass_id = p.id AND template = 'pass.created') THEN
    RETURN 0;
  END IF;

  SELECT regexp_replace(c.name, '[[:cntrl:]]+', ' ', 'g'), regexp_replace(b.name, '[[:cntrl:]]+', ' ', 'g'), b.timezone
    INTO v_company, v_building, v_zone
    FROM company c JOIN building b ON b.id = c.building_id WHERE c.id = p.company_id AND b.id = p.building_id;
  v_first := coalesce(nullif(regexp_replace(substring(p.visitor_name FROM '\S+'), '[[:cntrl:]./:@\\]+', '', 'g'), ''),
                      'visitor');
  BEGIN
    IF v_zone !~ '^[A-Za-z0-9]+([/_+-][A-Za-z0-9]+)*$' THEN v_zone := 'Asia/Kolkata'; END IF;
    v_from := to_char(p.valid_from AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI');
  EXCEPTION WHEN invalid_parameter_value THEN
    v_zone := 'Asia/Kolkata';
    v_from := to_char(p.valid_from AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI');
  END;
  v_to := to_char(p.valid_to AT TIME ZONE v_zone, 'YYYY-MM-DD HH24:MI');
  v_subject := 'Your visitor pass for ' || v_building;

  IF p.visitor_email IS NOT NULL THEN
    INSERT INTO notification (building_id, visitor_pass_id, channel, recipient_address, template, body_rendered)
    VALUES (p.building_id, p.id, 'EMAIL', p.visitor_email, 'pass.created',
            v_subject || E'\n\nHello ' || v_first || ', ' || v_company || ' has made you a visitor pass for ' || v_building
            || ', valid ' || v_from || ' (' || v_zone || ') to ' || v_to || ' (' || v_zone
            || E').\nShow this page at the gate: ' || p_link);
    v_n := v_n + 1;
  END IF;
  IF p.visitor_phone IS NOT NULL THEN
    INSERT INTO notification (building_id, visitor_pass_id, channel, recipient_address, template, body_rendered)
    VALUES (p.building_id, p.id, 'SMS', p.visitor_phone, 'pass.created',
            -- the second day only when there is one
            v_subject || ', ' || v_from || ' to '
            || CASE WHEN left(v_from, 10) = left(v_to, 10) THEN right(v_to, 5) ELSE v_to END || '. ' || p_link);
    v_n := v_n + 1;
  END IF;
  RETURN v_n;
END $$;

-- Each pass can send two messages, so making them is limited too: 60 an hour for a person, 300 for a building. Counted
-- from the passes themselves, which the web role cannot delete, and one at a time for each building, so parallel calls
-- cannot all slip under the limit.
CREATE INDEX visitor_pass_building_created_idx ON visitor_pass (building_id, created_at);
CREATE OR REPLACE FUNCTION pass_create(p_id uuid, p_company uuid, p_name text, p_phone text, p_email text, p_plate text,
                                       p_from timestamptz, p_to timestamptz, p_max integer, p_code_hmac text,
                                       p_token_hash text)
RETURNS TABLE (out_status text, out_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_building integer; v_person integer;
BEGIN
  IF app_building() IS NULL OR NOT (app_role() = 'building_manager' OR (app_role() = 'company_admin' AND app_company() = p_company)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL
     OR length(trim(coalesce(p_name, ''))) NOT BETWEEN 1 AND 80 OR p_to <= p_from
     OR p_to > p_from + interval '31 days 1 hour'
     OR p_from < now() - interval '10 minutes' OR p_from > now() + interval '90 days 10 minutes'
     OR p_to <= now() OR p_max NOT BETWEEN 1 AND 50
     OR (p_plate IS NOT NULL AND p_plate !~ '^[A-Z0-9]{2,20}$') THEN
    out_status := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM company WHERE id = p_company AND building_id = app_building() AND status = 'ACTIVE') THEN
    out_status := 'company_unavailable'; RETURN NEXT; RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('pass_create:' || app_building(), 0));
  SELECT count(*), count(*) FILTER (WHERE created_by = app_user()) INTO v_building, v_person
    FROM visitor_pass WHERE building_id = app_building() AND created_at > now() - interval '1 hour';
  IF v_building >= 300 OR v_person >= 60 THEN
    out_status := 'too_many'; RETURN NEXT; RETURN;
  END IF;
  BEGIN
    INSERT INTO visitor_pass (id, building_id, company_id, created_by, visitor_name, visitor_phone, visitor_email, plate_norm,
                              code_hmac, token_hash, valid_from, valid_to, max_entries)
    VALUES (p_id, app_building(), p_company, app_user(), trim(p_name), nullif(p_phone, ''), nullif(p_email, ''), p_plate,
            p_code_hmac, p_token_hash, p_from, p_to, p_max)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    out_status := 'code_taken'; RETURN NEXT; RETURN;
  END;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (app_building(), 'USER', app_user(), 'pass.created', 'visitor_pass', v_id, jsonb_build_object('company', p_company));
  out_status := 'created'; out_id := v_id; RETURN NEXT;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION queue_pass_message(uuid, text) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION queue_pass_message(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION queue_pass_message(uuid, text) TO app_rw;

-- 4. The link of a new platform admin is shown once and lasts a day. When it was lost, or ran out, the address was taken
-- for good: running the command again only said so. Now somebody who never used the link gets a new one and the old one
-- ends, as for a building manager. Every other existing account is still refused.
CREATE OR REPLACE FUNCTION platform_admin_create(p_email text, p_display_name text, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid := gen_random_uuid(); v_new boolean;
BEGIN
  INSERT INTO "user" (id, email, display_name, status) VALUES (v_user, lower(p_email), p_display_name, 'INVITED')
    ON CONFLICT (email) DO NOTHING;
  v_new := FOUND;
  IF v_new THEN
    INSERT INTO membership (user_id, role) VALUES (v_user, 'platform_admin');
  ELSE
    SELECT u.id INTO v_user FROM "user" u
     WHERE u.email = lower(p_email) AND u.status = 'INVITED' AND u.sandbox_id IS NULL
       AND (SELECT count(*) = 1 AND bool_and(m.role = 'platform_admin') FROM membership m WHERE m.user_id = u.id)
       FOR UPDATE OF u;
    IF v_user IS NULL THEN RETURN NULL; END IF;
    UPDATE "user" SET display_name = p_display_name WHERE id = v_user;
    UPDATE auth_token SET used_at = now() WHERE user_id = v_user AND used_at IS NULL;
  END IF;
  INSERT INTO auth_token (kind, token_hash, user_id, expires_at) VALUES ('INVITATION', p_token_hash, v_user, p_expires_at);
  INSERT INTO audit_log (actor_kind, action, subject_type, subject_id)
  VALUES ('SYSTEM', CASE WHEN v_new THEN 'platform.admin_created' ELSE 'platform.admin_link_renewed' END, 'user', v_user);
  RETURN v_user;
END $$;
