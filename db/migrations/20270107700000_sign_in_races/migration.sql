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
                             p_token_hash text, p_expires_at timestamptz)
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
  INSERT INTO session (user_id, device_id, active_building_id, token_hash, mfa_passed, expires_at)
  VALUES (app_user(), p_device, p_building, p_token_hash, p_mfa, p_expires_at);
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
    'session_open(text, membership_role, uuid, uuid, boolean, text, timestamptz)',
    'code_step_open(uuid, text, text, timestamptz)', 'otp_attempt(uuid, text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
GRANT EXECUTE ON FUNCTION session_open(text, membership_role, uuid, uuid, boolean, text, timestamptz),
  code_step_open(uuid, text, text, timestamptz), otp_attempt(uuid, text) TO app_rw;

-- 2. Every reset request cancelled the link before it, so a stranger who kept asking kept killing the owner's fresh link.
-- The last two links now work. The lock makes requests for one account take turns; clock_timestamp() keeps their order.
CREATE OR REPLACE FUNCTION create_password_reset(p_email text, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  SELECT id INTO v_user FROM "user" WHERE email = lower(p_email) AND status = 'ACTIVE' AND password_hash IS NOT NULL
    FOR NO KEY UPDATE;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  UPDATE auth_token SET used_at = now()
   WHERE user_id = v_user AND kind = 'PASSWORD_RESET' AND used_at IS NULL
     AND id NOT IN (SELECT id FROM auth_token
                     WHERE user_id = v_user AND kind = 'PASSWORD_RESET' AND used_at IS NULL AND expires_at > now()
                     ORDER BY created_at DESC LIMIT 1);
  INSERT INTO auth_token (kind, token_hash, user_id, expires_at, created_at)
    VALUES ('PASSWORD_RESET', p_token_hash, v_user, p_expires_at, clock_timestamp());
  RETURN v_user;
END $$;

-- Using one link ends the other. The account is locked first, so two links used at the same moment take turns and the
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
