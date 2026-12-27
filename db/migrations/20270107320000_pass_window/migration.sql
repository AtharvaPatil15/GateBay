-- AC-PASS-2: a visitor pass can start later and span several days. AC-SET-4: each building sets what the pass form
-- starts with.
ALTER TABLE building
  ADD COLUMN pass_default_hours integer NOT NULL DEFAULT 4 CHECK (pass_default_hours BETWEEN 1 AND 168),
  ADD COLUMN pass_default_entries integer NOT NULL DEFAULT 1 CHECK (pass_default_entries BETWEEN 1 AND 50);
GRANT UPDATE (pass_default_hours, pass_default_entries) ON building TO app_rw;

-- The window now has a limit at each end: it starts at most 90 days ahead and lasts at most 31 days. The extra hour is
-- for a pass that runs over the night the clocks go back; ten minutes allow for a form that was open for a while and
-- for two server clocks that differ a little.
CREATE OR REPLACE FUNCTION pass_create(p_id uuid, p_company uuid, p_name text, p_phone text, p_email text, p_plate text,
                                       p_from timestamptz, p_to timestamptz, p_max integer, p_code_hmac text,
                                       p_token_hash text)
RETURNS TABLE (out_status text, out_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF app_building() IS NULL OR NOT (app_role() = 'building_manager' OR (app_role() = 'company_admin' AND app_company() = p_company)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL
     OR length(trim(coalesce(p_name, ''))) NOT BETWEEN 1 AND 80 OR p_to <= p_from
     OR p_to > p_from + interval '31 days 1 hour'
     OR p_from < now() - interval '10 minutes' OR p_from > now() + interval '90 days 10 minutes'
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

-- The visitor's page showed India's time whatever the building's zone was. A new result column needs a new function.
DROP FUNCTION pass_public(text);
CREATE FUNCTION pass_public(p_token_hash text)
RETURNS TABLE (visitor_name text, plate_norm text, valid_from timestamptz, valid_to timestamptz, max_entries integer,
               entries_used integer, status pass_status, company_name text, building_name text, timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.visitor_name, p.plate_norm, p.valid_from, p.valid_to, p.max_entries, p.entries_used, p.status, c.name, b.name,
         b.timezone
    FROM visitor_pass p JOIN company c ON c.id = p.company_id AND c.building_id = p.building_id
    JOIN building b ON b.id = p.building_id
   WHERE p.token_hash = p_token_hash
$$;
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION pass_public(text) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION pass_public(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pass_public(text) TO app_rw;
