-- FR-32 asks for an audit row for each second-step result and each session that is ended. A wrong or right one-time
-- code left none, and neither did a password reset, which ends every session.

-- Where a sign-in event of this person is recorded: the building their session would open in.
CREATE FUNCTION audit_home_building(p_user uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT building_id FROM membership WHERE user_id = p_user AND building_id IS NOT NULL
   ORDER BY CASE role WHEN 'building_manager' THEN 1 WHEN 'company_admin' THEN 2 ELSE 3 END, created_at LIMIT 1
$$;

CREATE OR REPLACE FUNCTION otp_attempt(p_challenge uuid, p_code_hash text)
RETURNS TABLE (out_user_id uuid, out_outcome text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r otp_challenge%ROWTYPE;
BEGIN
  UPDATE otp_challenge SET attempts = attempts + 1
   WHERE id = p_challenge AND used_at IS NULL AND expires_at > now() AND attempts < 5
   RETURNING * INTO r;
  IF NOT FOUND THEN
    out_user_id := NULL;
    out_outcome := CASE WHEN EXISTS (SELECT 1 FROM otp_challenge WHERE id = p_challenge) THEN 'closed' ELSE 'unknown' END;
    RETURN NEXT; RETURN;
  END IF;
  IF r.code_hash = p_code_hash THEN
    UPDATE otp_challenge SET used_at = now() WHERE id = p_challenge AND used_at IS NULL;
    out_user_id := r.user_id; out_outcome := 'ok';
  ELSE
    out_user_id := NULL; out_outcome := CASE WHEN r.attempts >= 5 THEN 'locked' ELSE 'bad_code' END;
  END IF;
  -- at most five rows per code, because a locked code never gets here
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (audit_home_building(r.user_id), 'USER', r.user_id,
          CASE WHEN out_outcome = 'ok' THEN 'auth.code_accepted' ELSE 'auth.code_failed' END,
          'user', r.user_id, jsonb_build_object('outcome', out_outcome));
  RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION reset_password(p_token_hash text, p_password_hash text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid; v_n integer;
BEGIN
  UPDATE auth_token SET used_at = now()
   WHERE token_hash = p_token_hash AND kind = 'PASSWORD_RESET' AND used_at IS NULL AND expires_at > now()
   RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  UPDATE "user" SET password_hash = p_password_hash WHERE id = v_user AND status = 'ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'reset_not_usable'; END IF;
  UPDATE session SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (audit_home_building(v_user), 'USER', v_user, 'auth.password_reset', 'user', v_user,
          jsonb_build_object('sessions_ended', v_n));
  RETURN v_user;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION audit_home_building(uuid) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
-- only the two functions above use it, and they run as its owner
REVOKE ALL ON FUNCTION audit_home_building(uuid) FROM PUBLIC;
