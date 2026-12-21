-- Stage 1, part 2. Two jobs:
--  A. Close privilege-escalation holes found in review of the first schema migration: identity, membership and
--     token rows can no longer be written directly by the web role. They are created by SECURITY DEFINER
--     functions that check who is calling.
--  B. Add the auth functions (invitation, password reset, one-time code, device revoke, user status).
-- Edited as a new migration, not in place, because the first one is already committed.

-- ---------------------------------------------------------------------------------------------
-- A1. Sessions: a manager can no longer rewrite sessions of guard devices (it let them change the owner
--     and token hash). Device revocation moves into revoke_device() below.
-- ---------------------------------------------------------------------------------------------
DROP POLICY session_device_revoke ON session;

-- ---------------------------------------------------------------------------------------------
-- A2. auth_token: read-only for managers, never the hash, never writable by the web role.
-- ---------------------------------------------------------------------------------------------
DROP POLICY auth_token_scope ON auth_token;
REVOKE ALL ON auth_token FROM app_rw;
GRANT SELECT (id, kind, user_id, building_id, expires_at, used_at, created_at) ON auth_token TO app_rw;
CREATE POLICY auth_token_read ON auth_token FOR SELECT
  USING ((app_role() = 'building_manager' AND building_id = app_building()) OR app_role() = 'platform_admin');

-- ---------------------------------------------------------------------------------------------
-- A3. user and membership: no direct inserts. A manager may edit only people who belong to their building alone.
-- ---------------------------------------------------------------------------------------------
-- True when the user has memberships only in the caller's building, and all as guard or company admin.
-- It is a definer function because a policy runs with the caller's row visibility and could not see
-- memberships elsewhere.
CREATE FUNCTION app_manages_user(uid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app_role() = 'building_manager' AND app_building() IS NOT NULL
     AND EXISTS (SELECT 1 FROM membership m WHERE m.user_id = uid AND m.building_id = app_building()
                  AND m.role IN ('company_admin', 'guard'))
     AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.user_id = uid
                  AND (m.building_id IS DISTINCT FROM app_building() OR m.role NOT IN ('company_admin', 'guard')))
$$;

DROP POLICY user_insert ON "user";
DROP POLICY user_update ON "user";
REVOKE INSERT ON "user" FROM app_rw;
REVOKE UPDATE ON "user" FROM app_rw;
GRANT UPDATE (phone_e164, display_name) ON "user" TO app_rw;
CREATE POLICY user_update ON "user" FOR UPDATE
  USING (id = app_user() OR app_manages_user(id))
  WITH CHECK (id = app_user() OR app_manages_user(id));

DROP POLICY membership_insert ON membership;
REVOKE INSERT, UPDATE ON membership FROM app_rw;
-- Moving a membership to another person or building is not allowed, only changing company or role.
GRANT UPDATE (company_id, role) ON membership TO app_rw;

-- ---------------------------------------------------------------------------------------------
-- A4. building: settings are for managers; creating a building is for the platform admin.
-- ---------------------------------------------------------------------------------------------
DROP POLICY building_scope ON building;
CREATE POLICY building_read ON building FOR SELECT
  USING ((app_in_building(id)) OR app_role() = 'platform_admin');
CREATE POLICY building_insert ON building FOR INSERT WITH CHECK (app_role() = 'platform_admin');
CREATE POLICY building_update ON building FOR UPDATE
  USING ((id = app_building() AND app_role() = 'building_manager') OR app_role() = 'platform_admin')
  WITH CHECK ((id = app_building() AND app_role() = 'building_manager') OR app_role() = 'platform_admin');
REVOKE UPDATE ON building FROM app_rw;
GRANT UPDATE (name, timezone, total_bays, quota_mode, unknown_policy, escalation_minutes, sms_after_minutes,
  hard_timeout_minutes, auto_close_hours, photo_retention_days, event_retention_months, notify_channels)
  ON building TO app_rw;
DROP POLICY organisation_scope ON organisation;
CREATE POLICY organisation_read ON organisation FOR SELECT
  USING (app_role() = 'platform_admin' OR EXISTS (SELECT 1 FROM building b WHERE b.organisation_id = organisation.id));
CREATE POLICY organisation_write ON organisation FOR INSERT WITH CHECK (app_role() = 'platform_admin');
CREATE POLICY organisation_update ON organisation FOR UPDATE
  USING (app_role() = 'platform_admin') WITH CHECK (app_role() = 'platform_admin');

-- ---------------------------------------------------------------------------------------------
-- A5. Approval tokens and request state: the web role cannot mint tokens or move a request between states.
--     Stage 3 adds definer functions for those transitions (token issued server-side, one conditional update each).
-- ---------------------------------------------------------------------------------------------
DROP POLICY approval_token_insert ON approval_token;
DROP POLICY approval_token_update ON approval_token;
REVOKE INSERT, UPDATE, DELETE ON approval_token FROM app_rw;
REVOKE INSERT, UPDATE, DELETE ON access_request FROM app_rw;
GRANT INSERT (building_id, company_id, created_by_guard, plate_norm, purpose, deadline_at, hard_deadline_at)
  ON access_request TO app_rw;
GRANT UPDATE (purpose) ON access_request TO app_rw;

-- ---------------------------------------------------------------------------------------------
-- B. What the definer role may write (its functions are the only gate), then the functions.
-- ---------------------------------------------------------------------------------------------
GRANT SELECT ON otp_challenge TO app_definer;
GRANT INSERT, UPDATE ON "user", membership, auth_token TO app_definer;
GRANT UPDATE ON otp_challenge, session, guard_device TO app_definer;
GRANT INSERT ON audit_log TO app_definer;
DO $$
DECLARE t text;
BEGIN
  CREATE POLICY definer_read ON otp_challenge FOR SELECT TO app_definer USING (true);
  FOREACH t IN ARRAY ARRAY['user','membership','auth_token']
  LOOP
    EXECUTE format('CREATE POLICY definer_insert ON %I FOR INSERT TO app_definer WITH CHECK (true)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['user','membership','auth_token','otp_challenge','session','guard_device']
  LOOP
    EXECUTE format('CREATE POLICY definer_update ON %I FOR UPDATE TO app_definer USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
CREATE POLICY definer_audit_insert ON audit_log FOR INSERT TO app_definer WITH CHECK (true);

-- The session lookup gains a platform-admin flag and picks one role when a person holds several in a building.
DROP FUNCTION resolve_session(text);
CREATE FUNCTION resolve_session(p_token_hash text)
RETURNS TABLE (session_id uuid, user_id uuid, device_id uuid, active_building_id uuid, expires_at timestamptz,
               revoked_at timestamptz, user_status user_status, role membership_role, company_id uuid,
               is_platform_admin boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.user_id, s.device_id, s.active_building_id, s.expires_at, s.revoked_at, u.status,
         (SELECT m.role FROM membership m WHERE m.user_id = s.user_id AND m.building_id = s.active_building_id
           ORDER BY CASE m.role WHEN 'building_manager' THEN 1 WHEN 'company_admin' THEN 2 ELSE 3 END LIMIT 1),
         (SELECT m.company_id FROM membership m WHERE m.user_id = s.user_id AND m.building_id = s.active_building_id
           ORDER BY CASE m.role WHEN 'building_manager' THEN 1 WHEN 'company_admin' THEN 2 ELSE 3 END LIMIT 1),
         EXISTS (SELECT 1 FROM membership m WHERE m.user_id = s.user_id AND m.role = 'platform_admin')
  FROM session s JOIN "user" u ON u.id = s.user_id
  WHERE s.token_hash = p_token_hash
$$;

-- Invite: the only way a user, membership and invitation token come into being. Checks the caller itself.
CREATE FUNCTION invite_user(p_email text, p_display_name text, p_role membership_role, p_building_id uuid,
                            p_company_id uuid, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid := gen_random_uuid();
BEGIN
  IF app_role() = 'building_manager' THEN
    IF app_building() IS DISTINCT FROM p_building_id OR p_role NOT IN ('company_admin', 'guard') THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF app_role() = 'platform_admin' THEN
    IF p_role <> 'building_manager' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO "user" (id, email, display_name, status) VALUES (v_user, lower(p_email), p_display_name, 'INVITED');
  -- the check constraint and the composite key reject a company from another building or a wrong role shape
  INSERT INTO membership (user_id, building_id, company_id, role) VALUES (v_user, p_building_id, p_company_id, p_role);
  INSERT INTO auth_token (kind, token_hash, user_id, building_id, expires_at)
    VALUES ('INVITATION', p_token_hash, v_user, p_building_id, p_expires_at);
  RETURN v_user;
END $$;

-- Accept: consumes the token with one conditional update, sets the password, turns on the second step for
-- manager and company admin accounts (not for demo sandbox users, doc 03).
CREATE FUNCTION accept_invitation(p_token_hash text, p_password_hash text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid; v_mfa boolean;
BEGIN
  UPDATE auth_token SET used_at = now()
   WHERE token_hash = p_token_hash AND kind = 'INVITATION' AND used_at IS NULL AND expires_at > now()
   RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  v_mfa := EXISTS (SELECT 1 FROM membership m WHERE m.user_id = v_user AND m.role IN ('building_manager', 'company_admin'))
           AND (SELECT sandbox_id IS NULL FROM "user" WHERE id = v_user);
  UPDATE "user" SET password_hash = p_password_hash, status = 'ACTIVE', mfa_enabled = v_mfa
   WHERE id = v_user AND status = 'INVITED';
  IF NOT FOUND THEN RAISE EXCEPTION 'invitation_not_usable'; END IF; -- rolls the token update back too
  RETURN v_user;
END $$;

-- Reset: request. Returns the user id only if there is an active user (the caller answers the same either way).
CREATE FUNCTION create_password_reset(p_email text, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  SELECT id INTO v_user FROM "user" WHERE email = lower(p_email) AND status = 'ACTIVE' AND password_hash IS NOT NULL;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  UPDATE auth_token SET used_at = now() WHERE user_id = v_user AND kind = 'PASSWORD_RESET' AND used_at IS NULL;
  INSERT INTO auth_token (kind, token_hash, user_id, expires_at) VALUES ('PASSWORD_RESET', p_token_hash, v_user, p_expires_at);
  RETURN v_user;
END $$;

-- Reset: confirm. One conditional update, new password, every session of the user ends.
CREATE FUNCTION reset_password(p_token_hash text, p_password_hash text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  UPDATE auth_token SET used_at = now()
   WHERE token_hash = p_token_hash AND kind = 'PASSWORD_RESET' AND used_at IS NULL AND expires_at > now()
   RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  UPDATE "user" SET password_hash = p_password_hash WHERE id = v_user AND status = 'ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'reset_not_usable'; END IF;
  UPDATE session SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  RETURN v_user;
END $$;

-- Enable or disable a person. Managers: only people who belong to their building alone. Platform admin: anyone.
CREATE FUNCTION set_user_status(p_user uuid, p_status user_status)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_status NOT IN ('ACTIVE', 'DISABLED') THEN RAISE EXCEPTION 'invalid status'; END IF;
  IF NOT (app_manages_user(p_user) OR app_role() = 'platform_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "user" SET status = p_status
   WHERE id = p_user AND status IN ('ACTIVE', 'DISABLED') AND (p_status <> 'ACTIVE' OR password_hash IS NOT NULL);
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_status = 'DISABLED' THEN
    UPDATE session SET revoked_at = now() WHERE user_id = p_user AND revoked_at IS NULL;
  END IF;
  RETURN true;
END $$;

-- Revoke a guard device and end its sessions, in one step. Only the manager of the device's building.
CREATE FUNCTION revoke_device(p_device uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_role() IS DISTINCT FROM 'building_manager' THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE guard_device SET revoked_at = now()
   WHERE id = p_device AND building_id = app_building() AND revoked_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE session SET revoked_at = now() WHERE device_id = p_device AND revoked_at IS NULL;
  RETURN true;
END $$;

-- One-time code check. Counts every attempt, and a correct code can be used once. Returns an outcome,
-- never raises, so a wrong attempt is still counted.
CREATE FUNCTION otp_attempt(p_challenge uuid, p_code_hash text)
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
  RETURN NEXT;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app_manages_user(uuid)', 'resolve_session(text)',
    'invite_user(text, text, membership_role, uuid, uuid, text, timestamptz)',
    'accept_invitation(text, text)', 'create_password_reset(text, text, timestamptz)', 'reset_password(text, text)',
    'set_user_status(uuid, user_status)', 'revoke_device(uuid)', 'otp_attempt(uuid, text)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_rw', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
