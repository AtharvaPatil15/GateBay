-- Review fixes after Stage 1 (ADR-015 addendum).

-- 1. The web role may only append audit rows about itself. Before, any request could write a row with any actor
--    and any kind (including SYSTEM and SUPPORT). SYSTEM rows come from the worker, which bypasses RLS.
DROP POLICY audit_insert ON audit_log;
CREATE POLICY audit_insert ON audit_log FOR INSERT TO app_rw
  WITH CHECK (actor_kind IN ('USER', 'DEVICE')
              AND actor_id = app_user()
              AND (building_id IS NULL OR building_id = app_building()));

-- 2. A manager can cancel a pending invitation: the invited person is disabled and any open link stops working.
--    Re-enabling still needs a password hash, which an invited person never has, so cancelling is final.
CREATE OR REPLACE FUNCTION set_user_status(p_user uuid, p_status user_status)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_status NOT IN ('ACTIVE', 'DISABLED') THEN RAISE EXCEPTION 'invalid status'; END IF;
  IF NOT (app_manages_user(p_user) OR app_role() = 'platform_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "user" SET status = p_status
   WHERE id = p_user
     AND ((status IN ('ACTIVE', 'DISABLED') AND (p_status <> 'ACTIVE' OR password_hash IS NOT NULL))
          OR (status = 'INVITED' AND p_status = 'DISABLED'));
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_status = 'DISABLED' THEN
    UPDATE session SET revoked_at = now() WHERE user_id = p_user AND revoked_at IS NULL;
    UPDATE auth_token SET used_at = now() WHERE user_id = p_user AND used_at IS NULL;
  END IF;
  RETURN true;
END $$;
ALTER FUNCTION set_user_status(uuid, user_status) OWNER TO app_definer;
REVOKE ALL ON FUNCTION set_user_status(uuid, user_status) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_user_status(uuid, user_status) TO app_rw;
