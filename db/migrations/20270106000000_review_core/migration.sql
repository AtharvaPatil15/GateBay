-- Fixes from the review of 2026-12-26: inviting a person again, answers from a suspended company, claiming messages
-- before they are sent, and indexes for the worker's queries.

-- 1. A cancelled or expired invitation, or a disabled account, no longer blocks the address for good. A building
-- manager may invite it again when the account is theirs alone: one membership, in this building, as guard or company
-- admin, and not in use. The account is reused, so its history keeps pointing at the same person. Anything else falls
-- through to the INSERT and fails on the unique address, as before.
CREATE OR REPLACE FUNCTION invite_user(p_email text, p_display_name text, p_role membership_role, p_building_id uuid,
                                       p_company_id uuid, p_token_hash text, p_expires_at timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_user uuid;
BEGIN
  IF app_role() = 'building_manager' THEN
    IF app_building() IS DISTINCT FROM p_building_id OR p_role NOT IN ('company_admin', 'guard') THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT u.id INTO v_user FROM "user" u
     WHERE u.email = lower(p_email) AND u.status IN ('INVITED', 'DISABLED') AND u.sandbox_id IS NULL
       AND (SELECT count(*) = 1 AND bool_and(m.building_id IS NOT DISTINCT FROM p_building_id
                                             AND m.role IN ('company_admin', 'guard'))
              FROM membership m WHERE m.user_id = u.id)
       FOR UPDATE OF u;
  ELSIF app_role() = 'platform_admin' THEN
    IF p_role <> 'building_manager' THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    RAISE EXCEPTION 'forbidden' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_user IS NULL THEN
    v_user := gen_random_uuid();
    INSERT INTO "user" (id, email, display_name, status) VALUES (v_user, lower(p_email), p_display_name, 'INVITED');
    -- the check constraint and the composite key reject a company from another building or a wrong role shape
    INSERT INTO membership (user_id, building_id, company_id, role) VALUES (v_user, p_building_id, p_company_id, p_role);
  ELSE
    -- nothing of the old account may still open a door: no password, no link, no session
    UPDATE "user" SET display_name = p_display_name, status = 'INVITED', password_hash = NULL, mfa_enabled = false
     WHERE id = v_user;
    UPDATE membership SET company_id = p_company_id, role = p_role WHERE user_id = v_user;
    UPDATE auth_token SET used_at = now() WHERE user_id = v_user AND used_at IS NULL;
    UPDATE session SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  END IF;
  INSERT INTO auth_token (kind, token_hash, user_id, building_id, expires_at)
    VALUES ('INVITATION', p_token_hash, v_user, p_building_id, p_expires_at);
  RETURN v_user;
END $$;

-- 2. A suspended company cannot let cars in. Its admin can no longer answer, by link or in the console; the building
-- manager still can.
CREATE OR REPLACE FUNCTION request_may_answer(p_user uuid, p_building uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM membership m JOIN "user" u ON u.id = m.user_id
     WHERE m.user_id = p_user AND u.status = 'ACTIVE' AND m.building_id = p_building
       AND (m.role = 'building_manager'
            OR (m.role = 'company_admin' AND m.company_id = p_company
                AND EXISTS (SELECT 1 FROM company c
                             WHERE c.id = p_company AND c.building_id = p_building AND c.status = 'ACTIVE'))))
$$;

CREATE OR REPLACE FUNCTION request_decide(p_request uuid, p_approve boolean, p_token_hash text)
RETURNS TABLE(out_status text, out_current text, out_request uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r access_request%ROWTYPE; t approval_token%ROWTYPE; b building%ROWTYPE;
  v_user uuid; v_chan decided_channel; v_n integer;
BEGIN
  IF p_token_hash IS NOT NULL THEN
    SELECT * INTO t FROM approval_token WHERE token_hash = p_token_hash;
    IF NOT FOUND THEN out_status := 'not_found'; RETURN NEXT; RETURN; END IF;
    SELECT * INTO r FROM access_request WHERE id = t.access_request_id AND building_id = t.building_id;
    out_request := r.id;
    IF t.used_at IS NOT NULL THEN out_status := 'closed'; out_current := r.status::text; RETURN NEXT; RETURN; END IF;
    IF t.expires_at <= now() THEN out_status := 'token_expired'; out_current := r.status::text; RETURN NEXT; RETURN; END IF;
    -- shared here, exclusive in company_suspended: an answer and a suspension at the same moment take turns
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('company:' || r.company_id, 0));
    IF NOT request_may_answer(t.recipient_user_id, r.building_id, r.company_id) THEN
      out_status := 'forbidden'; RETURN NEXT; RETURN;
    END IF;
    v_user := t.recipient_user_id; v_chan := 'EMAIL_LINK';
  ELSE
    SELECT * INTO r FROM access_request WHERE id = p_request;
    IF NOT FOUND OR app_building() IS DISTINCT FROM r.building_id THEN
      out_status := 'not_found'; RETURN NEXT; RETURN;
    END IF;
    out_request := r.id;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('company:' || r.company_id, 0));
    IF NOT (app_role() = 'building_manager'
            OR (app_role() = 'company_admin' AND app_company() = r.company_id
                AND EXISTS (SELECT 1 FROM company c
                             WHERE c.id = r.company_id AND c.building_id = r.building_id AND c.status = 'ACTIVE'))) THEN
      out_status := 'forbidden'; RETURN NEXT; RETURN;
    END IF;
    v_user := app_user(); v_chan := 'INBOX';
  END IF;
  SELECT * INTO b FROM building WHERE id = r.building_id;
  UPDATE access_request
     SET status = CASE WHEN p_approve THEN 'APPROVED' ELSE 'DECLINED' END::request_status,
         decided_by = v_user, decided_channel = v_chan, decided_at = now(),
         admit_until = CASE WHEN p_approve THEN now() + make_interval(mins => b.approval_window_minutes) END
   WHERE id = r.id AND status IN ('PENDING', 'ESCALATED') AND hard_deadline_at > now();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN
    SELECT status::text INTO out_current FROM access_request WHERE id = r.id;
    out_status := 'closed'; RETURN NEXT; RETURN;
  END IF;
  IF p_token_hash IS NOT NULL THEN
    UPDATE approval_token SET used_at = now() WHERE id = t.id AND used_at IS NULL;
  END IF;
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  VALUES (r.building_id, 'USER', v_user, CASE WHEN p_approve THEN 'request.approved' ELSE 'request.declined' END,
          'access_request', r.id, jsonb_build_object('channel', v_chan));
  out_status := CASE WHEN p_approve THEN 'approved' ELSE 'declined' END;
  out_current := CASE WHEN p_approve THEN 'APPROVED' ELSE 'DECLINED' END;
  RETURN NEXT;
END $$;

-- What a company admin approved before the suspension, and nobody has used yet, ends with it. A manager's own
-- approval stands. An approver who no longer has an account counts as a company admin, so doubt means revoked.
CREATE FUNCTION company_suspended() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_actor uuid := app_user();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('company:' || NEW.id, 0));
  WITH gone AS (
    UPDATE access_request r SET status = 'REVOKED'
     WHERE r.company_id = NEW.id AND r.building_id = NEW.building_id AND r.status = 'APPROVED' AND r.consumed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.user_id = r.decided_by AND m.building_id = r.building_id
                                                    AND m.role = 'building_manager')
    RETURNING r.id)
  INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
  SELECT NEW.building_id, CASE WHEN v_actor IS NULL THEN 'SYSTEM' ELSE 'USER' END::audit_actor_kind, v_actor,
         'request.revoked', 'access_request', gone.id, jsonb_build_object('reason', 'company_suspended')
    FROM gone;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION company_suspended() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION company_suspended() OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
CREATE TRIGGER company_suspended AFTER UPDATE OF status ON company
  FOR EACH ROW WHEN (NEW.status = 'SUSPENDED' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION company_suspended();

-- 3. The worker claims a message for a few minutes, sends it with no transaction open, then records the result. A
-- column of its own, because send_after can be moved while a message is claimed (an email that fails brings the SMS
-- forward) and that must not release the claim.
ALTER TABLE notification ADD COLUMN claimed_until timestamptz;

-- 4. The worker asks for what is due every few seconds, across all buildings. These hold only the rows still waiting,
-- so they stay small while the tables grow. The first replaces an index on (status, send_after).
DROP INDEX notification_due_idx;
CREATE INDEX notification_due_idx ON notification (send_after) WHERE status = 'QUEUED';
CREATE INDEX access_request_open_end_idx ON access_request (hard_deadline_at) WHERE status IN ('PENDING', 'ESCALATED');
CREATE INDEX access_request_pending_idx ON access_request (deadline_at) WHERE status = 'PENDING';
CREATE INDEX visitor_pass_active_end_idx ON visitor_pass (valid_to) WHERE status = 'ACTIVE';
-- Deleting a request or a pass looks up its messages and gate events.
CREATE INDEX notification_request_idx ON notification (access_request_id) WHERE access_request_id IS NOT NULL;
CREATE INDEX notification_pass_idx ON notification (visitor_pass_id) WHERE visitor_pass_id IS NOT NULL;
CREATE INDEX gate_event_request_idx ON gate_event (access_request_id) WHERE access_request_id IS NOT NULL;
