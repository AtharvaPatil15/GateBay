-- Known issue 17: a stolen guard cookie worked from any browser. The guard page now makes a key the browser will not
-- export and registers its public half for the session; the web app then wants every gate call signed with it.

-- An ECDSA P-256 public key in SPKI form is always 91 bytes: 122 characters of unpadded base64url.
ALTER TABLE session ADD COLUMN proof_key text CHECK (proof_key ~ '^[A-Za-z0-9_-]{122}$');

-- The first key wins and is never replaced: the web role has no UPDATE on this column, and this function only fills an
-- empty one. The same key again is fine (a page reload, or an answer that got lost).
CREATE FUNCTION session_register_key(p_session uuid, p_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_key text;
BEGIN
  UPDATE session SET proof_key = p_key
   WHERE id = p_session AND user_id = app_user() AND device_id IS NOT NULL
     AND revoked_at IS NULL AND expires_at > now() AND proof_key IS NULL;
  IF FOUND THEN RETURN 'registered'; END IF;
  SELECT proof_key INTO v_key FROM session
   WHERE id = p_session AND user_id = app_user() AND device_id IS NOT NULL AND revoked_at IS NULL AND expires_at > now();
  IF v_key IS NULL THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN CASE WHEN v_key = p_key THEN 'same' ELSE 'taken' END;
END $$;

-- The session lookup also returns the key, and whether the session ended because its device was revoked in the last
-- 72 hours (known issue 21): the phone is told so, and may then hand over what it still holds. revoke_device() stamps
-- both rows in one transaction, so equal times mean "together".
DROP FUNCTION resolve_session(text);
CREATE FUNCTION resolve_session(p_token_hash text)
RETURNS TABLE (session_id uuid, user_id uuid, device_id uuid, active_building_id uuid, expires_at timestamptz,
               revoked_at timestamptz, user_status user_status, role membership_role, company_id uuid,
               is_platform_admin boolean, mfa_passed boolean, last_seen_at timestamptz, proof_key text,
               revoked_with_device boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.user_id, s.device_id, s.active_building_id, s.expires_at, s.revoked_at, u.status,
         (SELECT m.role FROM membership m WHERE m.user_id = s.user_id AND m.building_id = s.active_building_id
            AND (s.device_id IS NULL OR m.role = 'guard')
           ORDER BY CASE m.role WHEN 'building_manager' THEN 1 WHEN 'company_admin' THEN 2 ELSE 3 END LIMIT 1),
         (SELECT m.company_id FROM membership m WHERE m.user_id = s.user_id AND m.building_id = s.active_building_id
            AND (s.device_id IS NULL OR m.role = 'guard')
           ORDER BY CASE m.role WHEN 'building_manager' THEN 1 WHEN 'company_admin' THEN 2 ELSE 3 END LIMIT 1),
         s.device_id IS NULL AND EXISTS (SELECT 1 FROM membership m WHERE m.user_id = s.user_id AND m.role = 'platform_admin'),
         s.mfa_passed,
         s.updated_at,
         s.proof_key,
         EXISTS (SELECT 1 FROM guard_device d
                  WHERE d.id = s.device_id AND d.revoked_at = s.revoked_at AND d.revoked_at > now() - interval '72 hours')
  FROM session s JOIN "user" u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
$$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION session_register_key(uuid, text) OWNER TO app_definer;
ALTER FUNCTION resolve_session(text) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION session_register_key(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION resolve_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION session_register_key(uuid, text) TO app_rw;
GRANT EXECUTE ON FUNCTION resolve_session(text) TO app_rw;
