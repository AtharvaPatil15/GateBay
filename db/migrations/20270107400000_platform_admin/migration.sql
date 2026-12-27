-- Known issues 13 and 41, AC-AUTH-12: the way into a real installation. The operator creates the first platform admin
-- from the command line; a platform admin creates buildings and invites their managers. Each of these is one function
-- that checks the caller and writes the audit row itself, so no code path can do one without the other.

-- Is the caller a platform admin, by the database's own records and not only by the context the app set? Used inside
-- the functions below; the web role cannot call it.
CREATE FUNCTION app_is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app_role() IS NOT DISTINCT FROM 'platform_admin' AND EXISTS (
    SELECT 1 FROM membership m JOIN "user" u ON u.id = m.user_id
     WHERE m.user_id = app_user() AND m.role = 'platform_admin' AND u.status = 'ACTIVE' AND u.sandbox_id IS NULL)
$$;

-- The operator's command (npm run admin:create). Only the migration role may call it, so a bug in the web app can never
-- make a platform admin. NULL when the address already has an account, whatever that account is.
CREATE FUNCTION platform_admin_create(p_email text, p_display_name text, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid := gen_random_uuid();
BEGIN
  INSERT INTO "user" (id, email, display_name, status) VALUES (v_user, lower(p_email), p_display_name, 'INVITED')
    ON CONFLICT (email) DO NOTHING;
  IF NOT FOUND THEN RETURN NULL; END IF;
  INSERT INTO membership (user_id, role) VALUES (v_user, 'platform_admin');
  INSERT INTO auth_token (kind, token_hash, user_id, expires_at) VALUES ('INVITATION', p_token_hash, v_user, p_expires_at);
  INSERT INTO audit_log (actor_kind, action, subject_type, subject_id) VALUES ('SYSTEM', 'platform.admin_created', 'user', v_user);
  RETURN v_user;
END $$;

-- The list on the platform page: real buildings, who manages them, and when they were last used. Sandboxes are left
-- out (the page shows only their number), and so is everything else about a building: no cars, companies or staff.
CREATE FUNCTION platform_buildings()
RETURNS TABLE (building_id uuid, organisation_name text, building_name text, created_at timestamptz, managers jsonb,
               last_activity timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT app_is_platform_admin() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY
    SELECT b.id, o.name, b.name, b.created_at,
           coalesce((SELECT jsonb_agg(jsonb_build_object('name', u.display_name, 'email', u.email, 'status', u.status)
                                      ORDER BY m.created_at, u.email)
                       FROM membership m JOIN "user" u ON u.id = m.user_id
                      WHERE m.building_id = b.id AND m.role = 'building_manager'), '[]'::jsonb),
           greatest((SELECT max(e.occurred_at) FROM gate_event e WHERE e.building_id = b.id),
                    (SELECT max(s.updated_at) FROM session s WHERE s.active_building_id = b.id))
      FROM building b JOIN organisation o ON o.id = b.organisation_id
     WHERE o.sandbox_id IS NULL
     ORDER BY o.name, b.name, b.id;
END $$;

-- Invites a building manager. NULL when there is no such real building. The link is shown once, so a lost one must not
-- lock the address out: someone who never accepted this same invitation gets a new link, and the old one stops working.
-- Any other existing account fails on the unique address, as in invite_user.
CREATE FUNCTION platform_manager_invite(p_building uuid, p_email text, p_display_name text, p_token_hash text,
                                        p_expires_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  IF NOT app_is_platform_admin() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF NOT EXISTS (SELECT 1 FROM building b JOIN organisation o ON o.id = b.organisation_id
                  WHERE b.id = p_building AND o.sandbox_id IS NULL) THEN
    RETURN NULL;
  END IF;
  SELECT u.id INTO v_user FROM "user" u
   WHERE u.email = lower(p_email) AND u.status = 'INVITED' AND u.sandbox_id IS NULL
     AND (SELECT count(*) = 1 AND bool_and(m.building_id IS NOT DISTINCT FROM p_building AND m.role = 'building_manager')
            FROM membership m WHERE m.user_id = u.id)
     FOR UPDATE OF u;
  IF v_user IS NULL THEN
    v_user := invite_user(p_email, p_display_name, 'building_manager', p_building, NULL, p_token_hash, p_expires_at);
  ELSE
    UPDATE "user" SET display_name = p_display_name WHERE id = v_user;
    UPDATE auth_token SET used_at = now() WHERE user_id = v_user AND used_at IS NULL;
    INSERT INTO auth_token (kind, token_hash, user_id, building_id, expires_at)
      VALUES ('INVITATION', p_token_hash, v_user, p_building, p_expires_at);
  END IF;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (p_building, 'SUPPORT', app_user(), 'user.invited', 'user', v_user, jsonb_build_object('role', 'building_manager'));
  RETURN v_user;
END $$;

-- Organisation, building, first gate and first manager together, or none of them.
CREATE FUNCTION platform_building_create(p_organisation text, p_building text, p_gate text, p_email text,
                                         p_display_name text, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_org uuid := gen_random_uuid(); v_building uuid := gen_random_uuid();
BEGIN
  IF NOT app_is_platform_admin() THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege'; END IF;
  INSERT INTO organisation (id, name) VALUES (v_org, p_organisation);
  INSERT INTO building (id, organisation_id, name) VALUES (v_building, v_org, p_building);
  INSERT INTO gate (building_id, name) VALUES (v_building, p_gate);
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (v_building, 'SUPPORT', app_user(), 'platform.building_created', 'building', v_building,
          jsonb_build_object('organisation_id', v_org));
  PERFORM platform_manager_invite(v_building, p_email, p_display_name, p_token_hash, p_expires_at);
  RETURN v_building;
END $$;

-- Ownership transfer needs CREATE on the schema for the new owner. Held only for this step.
GRANT CREATE ON SCHEMA public TO app_definer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app_is_platform_admin()', 'platform_admin_create(text, text, text, timestamptz)',
    'platform_buildings()', 'platform_manager_invite(uuid, text, text, text, timestamptz)',
    'platform_building_create(text, text, text, text, text, text, timestamptz)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
GRANT EXECUTE ON FUNCTION platform_admin_create(text, text, text, timestamptz) TO app_migrate;
GRANT EXECUTE ON FUNCTION platform_buildings() TO app_rw;
GRANT EXECUTE ON FUNCTION platform_manager_invite(uuid, text, text, text, timestamptz) TO app_rw;
GRANT EXECUTE ON FUNCTION platform_building_create(text, text, text, text, text, text, timestamptz) TO app_rw;

-- With the functions in place the role needs no direct access, so the older broad policies go. Before, a platform admin
-- context could create and change organisations and buildings with plain SQL and no audit row, and could read every
-- person, membership and invitation of every tenant.
DROP POLICY organisation_write ON organisation;
DROP POLICY organisation_update ON organisation;
DROP POLICY building_insert ON building;
REVOKE INSERT, UPDATE ON organisation FROM app_rw;
REVOKE INSERT ON building FROM app_rw;
ALTER POLICY building_update ON building
  USING (id = app_building() AND app_role() = 'building_manager')
  WITH CHECK (id = app_building() AND app_role() = 'building_manager');
ALTER POLICY membership_read ON membership
  USING (user_id = app_user() OR (app_role() = 'building_manager' AND building_id = app_building()));
ALTER POLICY auth_token_read ON auth_token
  USING (app_role() = 'building_manager' AND building_id = app_building());
