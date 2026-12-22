-- The pass id now comes from the server, so the token (and with it the link and the six-digit code) can be worked out
-- again from the id and the app secret. A company admin can then open or resend a pass link at any time.
DROP FUNCTION pass_create(uuid, text, text, text, text, timestamptz, timestamptz, integer, text, text);

CREATE FUNCTION pass_create(p_id uuid, p_company uuid, p_name text, p_phone text, p_email text, p_plate text,
                            p_from timestamptz, p_to timestamptz, p_max integer, p_code_hmac text, p_token_hash text)
RETURNS TABLE (out_status text, out_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF app_building() IS NULL OR NOT (app_role() = 'building_manager' OR (app_role() = 'company_admin' AND app_company() = p_company)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF length(trim(coalesce(p_name, ''))) NOT BETWEEN 1 AND 80 OR p_to <= p_from OR p_to > p_from + interval '31 days'
     OR p_to <= now() OR p_max NOT BETWEEN 1 AND 50
     OR (p_plate IS NOT NULL AND p_plate !~ '^[A-Z0-9]{2,20}$') THEN
    out_status := 'invalid'; RETURN NEXT; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM company WHERE id = p_company AND building_id = app_building() AND status = 'ACTIVE') THEN
    out_status := 'company_unavailable'; RETURN NEXT; RETURN;
  END IF;
  BEGIN
    INSERT INTO visitor_pass (id, building_id, company_id, created_by, visitor_name, visitor_phone, visitor_email, plate_norm,
                              code_hmac, token_hash, valid_from, valid_to, max_entries)
    VALUES (p_id, app_building(), p_company, app_user(), trim(p_name), nullif(p_phone, ''), nullif(p_email, ''), p_plate,
            p_code_hmac, p_token_hash, p_from, p_to, p_max)
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    out_status := 'code_taken'; RETURN NEXT; RETURN;
  END;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (app_building(), 'USER', app_user(), 'pass.created', 'visitor_pass', v_id, jsonb_build_object('company', p_company));
  out_status := 'created'; out_id := v_id; RETURN NEXT;
END $$;


GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION pass_create(uuid, uuid, text, text, text, text, timestamptz, timestamptz, integer, text, text) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION pass_create(uuid, uuid, text, text, text, text, timestamptz, timestamptz, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pass_create(uuid, uuid, text, text, text, text, timestamptz, timestamptz, integer, text, text) TO app_rw;
