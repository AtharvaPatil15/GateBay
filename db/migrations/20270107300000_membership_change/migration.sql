-- A building manager can change a person's role (guard or company admin) or company without inviting them again
-- (AC-PPL-7). This replaces the ADR-015 rule that a role never changes after the invitation.
--
-- The caller says what the person has now. If somebody else changed it in the meantime the update matches nothing and
-- the answer is 'stale'. The audit row comes from the membership_audit trigger.
CREATE FUNCTION change_membership(p_user uuid, p_from_role membership_role, p_from_company uuid,
                                  p_role membership_role, p_company uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- app_manages_user: the caller is a building manager, and the person belongs to that building only, never as a
  -- building manager. That also rules out the caller's own account.
  IF NOT coalesce(app_manages_user(p_user), false)
     OR p_role IS NULL OR p_role NOT IN ('company_admin', 'guard') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_role = p_from_role AND p_company IS NOT DISTINCT FROM p_from_company THEN RETURN 'unchanged'; END IF;
  -- the check constraint and the composite key reject a company from another building or a wrong role shape
  UPDATE membership SET role = p_role, company_id = p_company
   WHERE user_id = p_user AND building_id = app_building()
     AND role = p_from_role AND company_id IS NOT DISTINCT FROM p_from_company;
  IF NOT FOUND THEN RETURN 'stale'; END IF;
  -- the same rule as accept_invitation; for someone still invited, accepting sets it
  UPDATE "user" SET mfa_enabled = (p_role = 'company_admin' AND sandbox_id IS NULL)
   WHERE id = p_user AND status <> 'INVITED';
  UPDATE session SET revoked_at = now() WHERE user_id = p_user AND revoked_at IS NULL;
  RETURN 'changed';
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION change_membership(uuid, membership_role, uuid, membership_role, uuid) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION change_membership(uuid, membership_role, uuid, membership_role, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION change_membership(uuid, membership_role, uuid, membership_role, uuid) TO app_rw;

-- The web role could still move a company admin to another company directly, which left their sessions running. Nothing
-- uses that any more.
DROP POLICY membership_update ON membership;
REVOKE UPDATE (company_id) ON membership FROM app_rw;
