-- Known issue 32: the web role can no longer create a notification itself. These two functions do it. The caller names
-- the request or pass and gives the text; the function checks the building, works out who may be told, and takes the
-- address from the database. So a bug in the web tier cannot turn the queue into a way to send anything to anyone.
--
-- AC-REQ-16: when a message failed or was cancelled. updated_at cannot say it, because retention touches the row later.
ALTER TABLE notification ADD COLUMN closed_at timestamptz;
UPDATE notification SET closed_at = updated_at WHERE status IN ('FAILED', 'CANCELLED');

GRANT INSERT ON notification TO app_definer;
CREATE POLICY definer_insert ON notification FOR INSERT TO app_definer WITH CHECK (true);

-- One person's messages about one request: the inbox entry and the email now, the SMS after the building's delay (at
-- once for an escalation). Returns how many were queued: 0 when this person cannot answer the request, when it is not
-- in the state the message is about, or when they were told already.
CREATE FUNCTION queue_request_message(p_request uuid, p_user uuid, p_template text,
                                      p_inbox text, p_email text, p_sms text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r access_request%ROWTYPE; v_email text; v_phone text; v_delay integer; v_n integer;
BEGIN
  IF (length(p_inbox) BETWEEN 1 AND 2000 AND length(p_email) BETWEEN 1 AND 2000
      AND length(p_sms) BETWEEN 1 AND 2000) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid text' USING ERRCODE = 'check_violation';
  END IF;
  -- the lock makes two calls for the same request take turns, so nobody is told twice
  SELECT * INTO r FROM access_request WHERE id = p_request FOR UPDATE;
  -- session_user is the login itself; unlike the app.* settings, the web role cannot change it
  IF session_user = 'app_worker' THEN
    IF r.id IS NULL OR coalesce(p_template, '') NOT IN ('request.new', 'request.escalated') THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
    END IF;
  ELSIF r.id IS NULL OR app_building() IS DISTINCT FROM r.building_id
        OR coalesce(app_role(), '') NOT IN ('guard', 'building_manager') OR p_template IS DISTINCT FROM 'request.new' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF r.status <> (CASE p_template WHEN 'request.new' THEN 'PENDING' ELSE 'ESCALATED' END)::request_status
     OR NOT request_may_answer(p_user, r.building_id, r.company_id)
     OR EXISTS (SELECT 1 FROM notification
                 WHERE access_request_id = r.id AND user_id = p_user AND template = p_template) THEN
    RETURN 0;
  END IF;
  SELECT email, phone_e164 INTO v_email, v_phone FROM "user" WHERE id = p_user;
  SELECT CASE p_template WHEN 'request.new' THEN sms_after_minutes ELSE 0 END INTO v_delay
    FROM building WHERE id = r.building_id;

  INSERT INTO notification (building_id, access_request_id, user_id, channel, template, body_rendered, status, sent_at)
  VALUES (r.building_id, r.id, p_user, 'INBOX', p_template, p_inbox, 'SENT', now());
  INSERT INTO notification (building_id, access_request_id, user_id, channel, recipient_address, template, body_rendered)
  VALUES (r.building_id, r.id, p_user, 'EMAIL', v_email, p_template, p_email);
  v_n := 2;
  IF v_phone IS NOT NULL THEN
    INSERT INTO notification (building_id, access_request_id, user_id, channel, recipient_address, template,
                              body_rendered, send_after)
    VALUES (r.building_id, r.id, p_user, 'SMS', v_phone, p_template, p_sms, now() + make_interval(mins => v_delay));
    v_n := 3;
  END IF;
  RETURN v_n;
END $$;

-- The visitor's link, to the email address and phone number on the pass. Once per pass.
CREATE FUNCTION queue_pass_message(p_pass uuid, p_email text, p_sms text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p visitor_pass%ROWTYPE; v_n integer := 0;
BEGIN
  IF (length(p_email) BETWEEN 1 AND 2000 AND length(p_sms) BETWEEN 1 AND 2000) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid text' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO p FROM visitor_pass WHERE id = p_pass FOR UPDATE;
  IF p.id IS NULL OR app_building() IS DISTINCT FROM p.building_id
     OR NOT coalesce(app_role() = 'building_manager'
                     OR (app_role() = 'company_admin' AND app_company() = p.company_id), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p.status <> 'ACTIVE'
     OR EXISTS (SELECT 1 FROM notification WHERE visitor_pass_id = p.id AND template = 'pass.created') THEN
    RETURN 0;
  END IF;
  IF p.visitor_email IS NOT NULL THEN
    INSERT INTO notification (building_id, visitor_pass_id, channel, recipient_address, template, body_rendered)
    VALUES (p.building_id, p.id, 'EMAIL', p.visitor_email, 'pass.created', p_email);
    v_n := v_n + 1;
  END IF;
  IF p.visitor_phone IS NOT NULL THEN
    INSERT INTO notification (building_id, visitor_pass_id, channel, recipient_address, template, body_rendered)
    VALUES (p.building_id, p.id, 'SMS', p.visitor_phone, 'pass.created', p_sms);
    v_n := v_n + 1;
  END IF;
  RETURN v_n;
END $$;

GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION queue_request_message(uuid, uuid, text, text, text, text) OWNER TO app_definer;
ALTER FUNCTION queue_pass_message(uuid, text, text) OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
REVOKE ALL ON FUNCTION queue_request_message(uuid, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION queue_pass_message(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION queue_request_message(uuid, uuid, text, text, text, text) TO app_rw, app_worker;
GRANT EXECUTE ON FUNCTION queue_pass_message(uuid, text, text) TO app_rw;

-- The web role keeps reading, and marking its own messages read. Deleting was granted but no policy ever allowed it.
DROP POLICY notification_insert ON notification;
REVOKE INSERT, DELETE ON notification FROM app_rw;
