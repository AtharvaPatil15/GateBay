-- Stage 6 hardening.
-- 1. Idle timeout: resolve_session also returns when the session was last used, and session_touch records use
--    (at most once every five minutes per session). The web app ends manager and company admin sessions after
--    30 minutes without use (doc 05 section 3).
DROP FUNCTION resolve_session(text);
CREATE FUNCTION resolve_session(p_token_hash text)
RETURNS TABLE (session_id uuid, user_id uuid, device_id uuid, active_building_id uuid, expires_at timestamptz,
               revoked_at timestamptz, user_status user_status, role membership_role, company_id uuid,
               is_platform_admin boolean, mfa_passed boolean, last_seen_at timestamptz)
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
         s.updated_at
  FROM session s JOIN "user" u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
$$;

CREATE FUNCTION session_touch(p_session uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE session SET updated_at = now()
   WHERE id = p_session AND revoked_at IS NULL AND updated_at < now() - interval '5 minutes'
$$;

-- 2. Worker heartbeat, read by the health page. One row, no tenant data, so no row level security is needed.
CREATE TABLE worker_heartbeat (
  id      smallint PRIMARY KEY CHECK (id = 1),
  beat_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO worker_heartbeat (id) VALUES (1);
REVOKE ALL ON worker_heartbeat FROM PUBLIC;
GRANT SELECT ON worker_heartbeat TO app_rw, app_worker;
GRANT UPDATE ON worker_heartbeat TO app_worker;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION resolve_session(text) OWNER TO app_definer;
ALTER FUNCTION session_touch(uuid) OWNER TO app_definer;
REVOKE ALL ON FUNCTION resolve_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION session_touch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_session(text) TO app_rw;
GRANT EXECUTE ON FUNCTION session_touch(uuid) TO app_rw;
REVOKE CREATE ON SCHEMA public FROM app_definer;
