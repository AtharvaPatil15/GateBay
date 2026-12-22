-- A session of a sandbox user must stay a sandbox session until the sandbox is deleted. Before this, demo_target
-- answered "nothing" for a sandbox past its limits, so the web app took the session for an ordinary one and dropped
-- the sandbox restrictions (invitations, plain names, sample photos only) in the minutes before the worker deleted
-- it. Now the question "which kind of session" has three answers: not a sandbox (no row), a live sandbox ('sandbox')
-- and an expired one ('expired'), and the web app treats an expired one as signed out.
CREATE OR REPLACE FUNCTION demo_target(p_session uuid, p_role text)
RETURNS TABLE (user_id uuid, email text, building_id uuid, company_id uuid, device_id uuid, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE sid uuid;
BEGIN
  SELECT u.sandbox_id INTO sid
    FROM session s JOIN "user" u ON u.id = s.user_id
   WHERE s.id = p_session AND s.revoked_at IS NULL AND s.expires_at > now();
  IF sid IS NULL THEN RETURN; END IF;
  -- Past its idle or total limit: gone for the visitor even before the worker deletes it, and never revived.
  IF NOT EXISTS (SELECT 1 FROM sandbox WHERE id = sid AND expires_at > now() AND hard_expires_at > now()) THEN
    IF p_role IS NULL THEN
      RETURN QUERY SELECT NULL::uuid, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, 'expired'::text;
    END IF;
    RETURN;
  END IF;
  IF p_role IS NULL THEN
    UPDATE sandbox SET last_active_at = now(),
           expires_at = least(hard_expires_at, now() + interval '24 hours')
     WHERE id = sid AND last_active_at < now() - interval '5 minutes';
    RETURN QUERY SELECT NULL::uuid, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, 'sandbox'::text;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT u.id, u.email, m.building_id, m.company_id,
           CASE WHEN m.role = 'guard' THEN (SELECT d.id FROM guard_device d WHERE d.building_id = m.building_id
                                             AND d.revoked_at IS NULL ORDER BY d.created_at LIMIT 1) END,
           m.role::text
      FROM "user" u JOIN membership m ON m.user_id = u.id
     WHERE u.sandbox_id = sid AND m.role::text = p_role AND u.status = 'ACTIVE'
     ORDER BY u.created_at LIMIT 1;
END $$;
