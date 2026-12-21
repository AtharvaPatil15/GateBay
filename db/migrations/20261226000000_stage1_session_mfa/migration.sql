-- Review findings on the sign-in service:
--  1. A session did not record whether the second step was done, so switching building could raise privilege without it.
--  2. A guard-device session resolved to the person's highest role, so a person who is both guard and manager could skip the code.
-- Sessions now record mfa_passed, only the web role can change two columns of a session, and a device session is always a guard.
ALTER TABLE session ADD COLUMN mfa_passed boolean NOT NULL DEFAULT false;

REVOKE UPDATE ON session FROM app_rw;
GRANT UPDATE (active_building_id, revoked_at) ON session TO app_rw;

DROP FUNCTION resolve_session(text);
CREATE FUNCTION resolve_session(p_token_hash text)
RETURNS TABLE (session_id uuid, user_id uuid, device_id uuid, active_building_id uuid, expires_at timestamptz,
               revoked_at timestamptz, user_status user_status, role membership_role, company_id uuid,
               is_platform_admin boolean, mfa_passed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.user_id, s.device_id, s.active_building_id, s.expires_at, s.revoked_at, u.status,
         (SELECT m.role FROM membership m WHERE m.user_id = s.user_id AND m.building_id = s.active_building_id
            AND (s.device_id IS NULL OR m.role = 'guard')
           ORDER BY CASE m.role WHEN 'building_manager' THEN 1 WHEN 'company_admin' THEN 2 ELSE 3 END LIMIT 1),
         (SELECT m.company_id FROM membership m WHERE m.user_id = s.user_id AND m.building_id = s.active_building_id
            AND (s.device_id IS NULL OR m.role = 'guard')
           ORDER BY CASE m.role WHEN 'building_manager' THEN 1 WHEN 'company_admin' THEN 2 ELSE 3 END LIMIT 1),
         s.device_id IS NULL AND EXISTS (SELECT 1 FROM membership m WHERE m.user_id = s.user_id AND m.role = 'platform_admin'),
         s.mfa_passed
  FROM session s JOIN "user" u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
$$;
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION resolve_session(text) OWNER TO app_definer;
REVOKE ALL ON FUNCTION resolve_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_session(text) TO app_rw;
REVOKE CREATE ON SCHEMA public FROM app_definer;
