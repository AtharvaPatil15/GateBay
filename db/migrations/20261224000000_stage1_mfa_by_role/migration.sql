-- Review finding: a manager could change a guard's membership to company admin and skip the second step.
-- 1. Roles can no longer be edited (a different role means a new invitation, which sets the second step at accept time).
-- 2. Login decides whether a code is needed from the person's current roles, not from a flag stored earlier.
REVOKE UPDATE ON membership FROM app_rw;
GRANT UPDATE (company_id) ON membership TO app_rw;

DROP FUNCTION auth_lookup_user(text);
CREATE FUNCTION auth_lookup_user(p_email text)
RETURNS TABLE (id uuid, password_hash text, status user_status, mfa_enabled boolean, is_sandbox boolean, memberships jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.password_hash, u.status, u.mfa_enabled, u.sandbox_id IS NOT NULL,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('building_id', m.building_id, 'company_id', m.company_id, 'role', m.role)
                                    ORDER BY m.created_at)
                   FROM membership m WHERE m.user_id = u.id), '[]'::jsonb)
  FROM "user" u WHERE u.email = lower(p_email)
$$;
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION auth_lookup_user(text) OWNER TO app_definer;
REVOKE ALL ON FUNCTION auth_lookup_user(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_lookup_user(text) TO app_rw;
REVOKE CREATE ON SCHEMA public FROM app_definer;
