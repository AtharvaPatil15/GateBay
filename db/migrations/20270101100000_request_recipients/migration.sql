-- A guard raising a request has to know whom to notify, but a guard cannot read memberships or users. This returns
-- only what the message needs (id, name, email, phone) for the active admins of one company in the caller's building.
CREATE FUNCTION request_recipients(p_company uuid)
RETURNS TABLE (user_id uuid, display_name text, email text, phone_e164 text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_building() IS NULL OR app_role() NOT IN ('guard', 'building_manager') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT u.id, u.display_name, u.email, u.phone_e164
      FROM membership m JOIN "user" u ON u.id = m.user_id
     WHERE m.building_id = app_building() AND m.company_id = p_company AND m.role = 'company_admin' AND u.status = 'ACTIVE'
     ORDER BY u.email;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION request_recipients(uuid) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION request_recipients(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_recipients(uuid) TO app_rw;
