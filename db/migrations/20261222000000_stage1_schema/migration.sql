-- Stage 1: full schema from docs/03-erd-and-data-dictionary.md, row level security, roles, definer functions.
-- Synthetic data only. Written as SQL because policies, partial indexes and check constraints are not
-- expressible in schema.prisma. db/schema.prisma mirrors the tables for typed access.

-- ---------------------------------------------------------------------------------------------
-- 1. Types
-- ---------------------------------------------------------------------------------------------
CREATE TYPE quota_mode           AS ENUM ('WARN', 'BLOCK');
CREATE TYPE unknown_policy       AS ENUM ('REQUIRE_APPROVAL', 'ADMIT_AND_FLAG');
CREATE TYPE company_status       AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE user_status          AS ENUM ('INVITED', 'ACTIVE', 'DISABLED');
CREATE TYPE membership_role      AS ENUM ('platform_admin', 'building_manager', 'company_admin', 'guard');
CREATE TYPE vehicle_type         AS ENUM ('CAR', 'TWO_WHEELER', 'OTHER');
CREATE TYPE pass_status          AS ENUM ('ACTIVE', 'USED', 'REVOKED', 'EXPIRED');
CREATE TYPE request_status       AS ENUM ('PENDING', 'ESCALATED', 'APPROVED', 'DECLINED', 'EXPIRED', 'CANCELLED', 'REVOKED');
CREATE TYPE decided_channel      AS ENUM ('INBOX', 'EMAIL_LINK', 'SMS_LINK');
CREATE TYPE notification_channel AS ENUM ('INBOX', 'EMAIL', 'SMS');
CREATE TYPE gate_direction       AS ENUM ('IN', 'OUT');
CREATE TYPE gate_result          AS ENUM ('ALLOWED', 'ALLOWED_FLAGGED', 'DENIED', 'TURNED_AWAY', 'AUTO_CLOSED');
CREATE TYPE notification_status  AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'SUPPRESSED_DEMO');
CREATE TYPE csv_import_status    AS ENUM ('DRY_RUN', 'COMMITTED', 'EXPIRED');
CREATE TYPE audit_actor_kind     AS ENUM ('USER', 'DEVICE', 'SYSTEM', 'SUPPORT');
CREATE TYPE auth_token_kind      AS ENUM ('INVITATION', 'PASSWORD_RESET');

-- ---------------------------------------------------------------------------------------------
-- 2. Request context helpers (doc 03 section 3.2). An unset or empty setting yields NULL, so a policy
--    that compares against it matches no rows. They only read transaction-local settings.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app_user()     RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
CREATE FUNCTION app_building() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.building_id', true), '')::uuid $$;
CREATE FUNCTION app_company()  RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.company_id', true), '')::uuid $$;
CREATE FUNCTION app_role()     RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.role', true), '') $$;

-- True for a row of the context building when the role may see operational data of that building.
CREATE FUNCTION app_in_building(b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT b IS NOT NULL AND b = app_building() AND app_role() IN ('building_manager', 'guard', 'company_admin')
$$;
-- True when the row's company is visible: building-wide roles see all, a company admin only their own.
CREATE FUNCTION app_company_ok(c uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT app_role() IN ('building_manager', 'guard') OR (app_role() = 'company_admin' AND c IS NOT NULL AND c = app_company())
$$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------
CREATE TABLE sandbox (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expires_at        timestamptz NOT NULL,
  hard_expires_at   timestamptz NOT NULL,
  last_active_at    timestamptz NOT NULL DEFAULT now(),
  created_ip_bucket text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organisation (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  sandbox_id  uuid REFERENCES sandbox (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- One sandbox holds one organisation in v1 (doc 03 data dictionary).
CREATE UNIQUE INDEX organisation_sandbox_key ON organisation (sandbox_id) WHERE sandbox_id IS NOT NULL;

CREATE TABLE building (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id         uuid NOT NULL REFERENCES organisation (id) ON DELETE CASCADE,
  name                    text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  timezone                text NOT NULL DEFAULT 'Asia/Kolkata',
  total_bays              integer NOT NULL DEFAULT 0 CHECK (total_bays >= 0),
  quota_mode              quota_mode NOT NULL DEFAULT 'WARN',
  unknown_policy          unknown_policy NOT NULL DEFAULT 'REQUIRE_APPROVAL',
  escalation_minutes      integer NOT NULL DEFAULT 5  CHECK (escalation_minutes BETWEEN 1 AND 30),
  sms_after_minutes       integer NOT NULL DEFAULT 2  CHECK (sms_after_minutes BETWEEN 0 AND 30),
  hard_timeout_minutes    integer NOT NULL DEFAULT 30 CHECK (hard_timeout_minutes BETWEEN 5 AND 120),
  auto_close_hours        integer NOT NULL DEFAULT 18 CHECK (auto_close_hours BETWEEN 6 AND 48),
  photo_retention_days    integer NOT NULL DEFAULT 30 CHECK (photo_retention_days BETWEEN 1 AND 90),
  event_retention_months  integer NOT NULL DEFAULT 12 CHECK (event_retention_months BETWEEN 1 AND 36),
  notify_channels         notification_channel[] NOT NULL DEFAULT '{INBOX,EMAIL,SMS}',
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (hard_timeout_minutes > escalation_minutes),
  CHECK (notify_channels[1] = 'INBOX')
);
CREATE INDEX building_organisation_idx ON building (organisation_id);

CREATE TABLE gate (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, building_id),
  UNIQUE (building_id, name)
);

CREATE TABLE company (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  bay_limit   integer NOT NULL DEFAULT 0 CHECK (bay_limit >= 0),
  status      company_status NOT NULL DEFAULT 'ACTIVE',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, building_id),
  UNIQUE (building_id, name)
);

CREATE TABLE "user" (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sandbox_id    uuid REFERENCES sandbox (id) ON DELETE CASCADE,
  email         text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) <= 254),
  phone_e164    text CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  password_hash text,
  display_name  text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
  mfa_enabled   boolean NOT NULL DEFAULT false,
  status        user_status NOT NULL DEFAULT 'INVITED',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_sandbox_idx ON "user" (sandbox_id);

CREATE TABLE membership (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  building_id uuid REFERENCES building (id) ON DELETE CASCADE,
  company_id  uuid,
  role        membership_role NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- The company must belong to the same building (composite key keeps tenants from mixing).
  FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE CASCADE,
  CONSTRAINT membership_role_scope CHECK (
    (role IN ('guard', 'building_manager') AND building_id IS NOT NULL AND company_id IS NULL) OR
    (role = 'company_admin'               AND building_id IS NOT NULL AND company_id IS NOT NULL) OR
    (role = 'platform_admin'              AND building_id IS NULL     AND company_id IS NULL)
  ),
  UNIQUE NULLS NOT DISTINCT (user_id, building_id, company_id, role)
);
CREATE INDEX membership_building_idx ON membership (building_id);

CREATE TABLE guard_device (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  label       text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  key_hmac    text NOT NULL UNIQUE,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, building_id)
);

CREATE TABLE session (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  device_id          uuid REFERENCES guard_device (id) ON DELETE CASCADE,
  active_building_id uuid REFERENCES building (id) ON DELETE CASCADE,
  token_hash         text NOT NULL UNIQUE,
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX session_user_idx ON session (user_id);
CREATE INDEX session_device_idx ON session (device_id) WHERE device_id IS NOT NULL;

CREATE TABLE otp_challenge (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  attempts   integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_challenge_user_idx ON otp_challenge (user_id);

-- Not in doc 03: invitations (POST /invitations) and password reset (doc 04) need a place to keep a hashed
-- single-use token. Recorded in ADR-014 and docs/known-issues.md.
CREATE TABLE auth_token (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        auth_token_kind NOT NULL,
  token_hash  text NOT NULL UNIQUE,
  user_id     uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  building_id uuid REFERENCES building (id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_token_user_idx ON auth_token (user_id);

CREATE TABLE vehicle (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id  uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  company_id   uuid NOT NULL,
  plate_norm   text NOT NULL CHECK (plate_norm ~ '^[A-Z0-9]{6,12}$'),
  owner_name   text CHECK (length(owner_name) <= 80),
  vehicle_type vehicle_type NOT NULL DEFAULT 'CAR',
  active       boolean NOT NULL DEFAULT true,
  valid_until  date,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE CASCADE,
  UNIQUE (id, building_id)
);
CREATE UNIQUE INDEX vehicle_active_plate_key ON vehicle (building_id, plate_norm) WHERE active;
CREATE INDEX vehicle_company_idx ON vehicle (company_id);

CREATE TABLE company_occupancy (
  company_id    uuid PRIMARY KEY,
  building_id   uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  inside_count  integer NOT NULL DEFAULT 0 CHECK (inside_count >= 0),
  recomputed_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE CASCADE
);

CREATE TABLE visitor_pass (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id   uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  company_id    uuid NOT NULL,
  created_by    uuid REFERENCES "user" (id) ON DELETE SET NULL,
  visitor_name  text NOT NULL CHECK (length(visitor_name) BETWEEN 1 AND 60),
  visitor_phone text,
  visitor_email text,
  plate_norm    text CHECK (plate_norm ~ '^[A-Z0-9]{6,12}$'),
  code_hmac     text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  valid_from    timestamptz NOT NULL,
  valid_to      timestamptz NOT NULL,
  max_entries   integer NOT NULL DEFAULT 1 CHECK (max_entries >= 1),
  entries_used  integer NOT NULL DEFAULT 0 CHECK (entries_used >= 0),
  status        pass_status NOT NULL DEFAULT 'ACTIVE',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE CASCADE,
  UNIQUE (id, building_id),
  CHECK (valid_to > valid_from),
  CHECK (entries_used <= max_entries)
);
CREATE UNIQUE INDEX visitor_pass_active_code_key ON visitor_pass (building_id, code_hmac) WHERE status = 'ACTIVE';
CREATE INDEX visitor_pass_company_idx ON visitor_pass (company_id);

CREATE TABLE access_request (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id        uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  company_id         uuid NOT NULL,
  created_by_guard   uuid REFERENCES "user" (id) ON DELETE SET NULL,
  plate_norm         text NOT NULL CHECK (plate_norm ~ '^[A-Z0-9]{6,12}$'),
  purpose            text CHECK (length(purpose) <= 80),
  status             request_status NOT NULL DEFAULT 'PENDING',
  deadline_at        timestamptz NOT NULL,
  hard_deadline_at   timestamptz NOT NULL,
  decided_by         uuid REFERENCES "user" (id) ON DELETE SET NULL,
  decided_channel    decided_channel,
  decided_at         timestamptz,
  admit_until        timestamptz,
  consumed_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE CASCADE,
  UNIQUE (id, building_id),
  CHECK (hard_deadline_at > deadline_at)
);
CREATE UNIQUE INDEX access_request_open_key ON access_request (building_id, company_id, plate_norm) WHERE status IN ('PENDING', 'ESCALATED');
CREATE INDEX access_request_deadline_idx ON access_request (building_id, status, deadline_at);
CREATE INDEX access_request_hard_deadline_idx ON access_request (building_id, status, hard_deadline_at);
CREATE INDEX access_request_company_idx ON access_request (company_id);

CREATE TABLE approval_token (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id       uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  access_request_id uuid NOT NULL,
  recipient_user_id uuid REFERENCES "user" (id) ON DELETE CASCADE,
  token_hash        text NOT NULL UNIQUE,
  channel           notification_channel NOT NULL,
  expires_at        timestamptz NOT NULL,
  used_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (access_request_id, building_id) REFERENCES access_request (id, building_id) ON DELETE CASCADE
);
CREATE INDEX approval_token_request_idx ON approval_token (access_request_id);

CREATE TABLE gate_event (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id   uuid NOT NULL UNIQUE,
  building_id       uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  gate_id           uuid NOT NULL,
  device_id         uuid REFERENCES guard_device (id) ON DELETE SET NULL,
  guard_user_id     uuid REFERENCES "user" (id) ON DELETE SET NULL,
  vehicle_id        uuid,
  visitor_pass_id   uuid,
  access_request_id uuid,
  plate_norm        text NOT NULL CHECK (plate_norm ~ '^[A-Z0-9]{6,12}$'),
  direction         gate_direction NOT NULL,
  result            gate_result NOT NULL,
  reason_code       text NOT NULL CHECK (reason_code IN (
                      'BLOCKLISTED', 'APPROVED_REQUEST', 'PASS_VALID', 'REG_ACTIVE_OK', 'REG_OVER_LIMIT_WARN',
                      'REG_OVER_LIMIT_ASK', 'REG_INACTIVE', 'REG_EXPIRED', 'UNKNOWN_ASK', 'UNKNOWN_FLAG',
                      'MANUAL_REFUSAL')),
  flagged           boolean NOT NULL DEFAULT false,
  occurred_at       timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (gate_id, building_id) REFERENCES gate (id, building_id) ON DELETE CASCADE,
  FOREIGN KEY (vehicle_id, building_id) REFERENCES vehicle (id, building_id) ON DELETE SET NULL (vehicle_id),
  FOREIGN KEY (visitor_pass_id, building_id) REFERENCES visitor_pass (id, building_id) ON DELETE SET NULL (visitor_pass_id),
  FOREIGN KEY (access_request_id, building_id) REFERENCES access_request (id, building_id) ON DELETE SET NULL (access_request_id),
  UNIQUE (id, building_id),
  -- at most one admission basis
  CHECK (num_nonnulls(vehicle_id, visitor_pass_id, access_request_id) <= 1)
);
-- An approved request admits once.
CREATE UNIQUE INDEX gate_event_request_admits_once ON gate_event (access_request_id)
  WHERE direction = 'IN' AND result IN ('ALLOWED', 'ALLOWED_FLAGGED') AND access_request_id IS NOT NULL;
CREATE INDEX gate_event_time_idx ON gate_event (building_id, occurred_at DESC);
CREATE INDEX gate_event_plate_idx ON gate_event (building_id, plate_norm, occurred_at DESC);

CREATE TABLE plate_read (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id   uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  gate_event_id uuid,
  image_key     text,
  text_read     text,
  confidence    real CHECK (confidence BETWEEN 0 AND 1),
  text_confirmed text,
  delete_after  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (gate_event_id, building_id) REFERENCES gate_event (id, building_id) ON DELETE SET NULL (gate_event_id)
);
CREATE INDEX plate_read_delete_idx ON plate_read (delete_after) WHERE image_key IS NOT NULL;

CREATE TABLE notification (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id       uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  access_request_id uuid,
  visitor_pass_id   uuid,
  user_id           uuid REFERENCES "user" (id) ON DELETE CASCADE,
  channel           notification_channel NOT NULL,
  recipient_address text,
  template          text NOT NULL,
  body_rendered     text,
  status            notification_status NOT NULL DEFAULT 'QUEUED',
  provider_id       text,
  send_after        timestamptz NOT NULL DEFAULT now(),
  sent_at           timestamptz,
  read_at           timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (access_request_id, building_id) REFERENCES access_request (id, building_id) ON DELETE CASCADE,
  FOREIGN KEY (visitor_pass_id, building_id) REFERENCES visitor_pass (id, building_id) ON DELETE CASCADE,
  CHECK (user_id IS NOT NULL OR recipient_address IS NOT NULL)
);
CREATE INDEX notification_due_idx ON notification (status, send_after);
CREATE INDEX notification_user_idx ON notification (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE blocklist_entry (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  plate_norm  text NOT NULL CHECK (plate_norm ~ '^[A-Z0-9]{6,12}$'),
  reason      text CHECK (length(reason) <= 200),
  added_by    uuid REFERENCES "user" (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (building_id, plate_norm)
);

CREATE TABLE csv_import (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id   uuid NOT NULL REFERENCES building (id) ON DELETE CASCADE,
  company_id    uuid NOT NULL,
  created_by    uuid REFERENCES "user" (id) ON DELETE SET NULL,
  rows_accepted jsonb NOT NULL DEFAULT '[]',
  rows_rejected jsonb NOT NULL DEFAULT '[]',
  status        csv_import_status NOT NULL DEFAULT 'DRY_RUN',
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, building_id) REFERENCES company (id, building_id) ON DELETE CASCADE
);

-- No foreign keys on purpose (doc 03 section 3.5): deleting a building or user never cascades into the log.
CREATE TABLE audit_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  building_id  uuid,
  actor_kind   audit_actor_kind NOT NULL,
  actor_id     uuid,
  action       text NOT NULL CHECK (length(action) BETWEEN 1 AND 80),
  subject_type text,
  subject_id   uuid,
  detail       jsonb NOT NULL DEFAULT '{}',
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_building_idx ON audit_log (building_id, at DESC);

-- updated_at maintenance
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT table_name FROM information_schema.columns
           WHERE table_schema = 'public' AND column_name = 'updated_at'
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_updated_at', t);
  END LOOP;
END $$;

-- The occupancy row is created in the same transaction as the company (doc 03 notes).
CREATE FUNCTION company_create_occupancy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO company_occupancy (company_id, building_id) VALUES (NEW.id, NEW.building_id);
  RETURN NEW;
END $$;
CREATE TRIGGER company_occupancy_init AFTER INSERT ON company FOR EACH ROW EXECUTE FUNCTION company_create_occupancy();

-- ---------------------------------------------------------------------------------------------
-- 4. Audit log is append-only for everyone (defence in depth beside the missing privileges).
--    Only audit_retention may delete, and only rows its policy lets it see.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION audit_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'audit_retention' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only (% by %)', TG_OP, current_user USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_guard();
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_guard();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_guard();

-- ---------------------------------------------------------------------------------------------
-- 5. Row level security. ENABLE and FORCE on every table. No policy means no access.
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sandbox','organisation','building','gate','company','user','membership','guard_device',
    'session','otp_challenge','auth_token','vehicle','company_occupancy','visitor_pass','access_request',
    'approval_token','gate_event','plate_read','notification','blocklist_entry','csv_import','audit_log']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- organisation and building: platform admin sees all; others only their own building's organisation.
CREATE POLICY building_scope ON building
  USING (id = app_building() OR app_role() = 'platform_admin')
  WITH CHECK (id = app_building() OR app_role() = 'platform_admin');
CREATE POLICY organisation_scope ON organisation
  USING (app_role() = 'platform_admin' OR EXISTS (SELECT 1 FROM building b WHERE b.organisation_id = organisation.id))
  WITH CHECK (app_role() = 'platform_admin');

CREATE POLICY gate_scope ON gate
  USING (app_in_building(building_id)) WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');

CREATE POLICY company_scope ON company
  USING (app_in_building(building_id) AND app_company_ok(id))
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');

CREATE POLICY guard_device_scope ON guard_device
  USING (app_in_building(building_id) AND app_role() = 'building_manager')
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');

-- user: yourself, or anyone who has a membership you can see (a manager sees their building's people).
CREATE POLICY user_read ON "user" FOR SELECT
  USING (id = app_user() OR EXISTS (SELECT 1 FROM membership m WHERE m.user_id = "user".id));
CREATE POLICY user_insert ON "user" FOR INSERT
  WITH CHECK (app_role() IN ('building_manager', 'platform_admin'));
CREATE POLICY user_update ON "user" FOR UPDATE
  USING (id = app_user() OR (app_role() = 'building_manager' AND EXISTS (SELECT 1 FROM membership m WHERE m.user_id = "user".id)))
  WITH CHECK (id = app_user() OR (app_role() = 'building_manager' AND EXISTS (SELECT 1 FROM membership m WHERE m.user_id = "user".id)));

-- membership: you see your own; a manager sees and manages guards and company admins of their building;
-- the platform admin manages everything. A manager cannot create manager or platform memberships.
CREATE POLICY membership_read ON membership FOR SELECT
  USING (user_id = app_user()
         OR (app_role() = 'building_manager' AND building_id = app_building())
         OR app_role() = 'platform_admin');
CREATE POLICY membership_insert ON membership FOR INSERT
  WITH CHECK ((app_role() = 'building_manager' AND building_id = app_building() AND role IN ('company_admin', 'guard'))
              OR app_role() = 'platform_admin');
CREATE POLICY membership_update ON membership FOR UPDATE
  USING ((app_role() = 'building_manager' AND building_id = app_building() AND role IN ('company_admin', 'guard'))
         OR app_role() = 'platform_admin')
  WITH CHECK ((app_role() = 'building_manager' AND building_id = app_building() AND role IN ('company_admin', 'guard'))
              OR app_role() = 'platform_admin');
CREATE POLICY membership_delete ON membership FOR DELETE
  USING ((app_role() = 'building_manager' AND building_id = app_building() AND role IN ('company_admin', 'guard'))
         OR app_role() = 'platform_admin');

-- session and otp: only the owner. A manager may end sessions of devices in their building.
CREATE POLICY session_owner ON session
  USING (user_id = app_user())
  WITH CHECK (user_id = app_user()
              AND (active_building_id IS NULL OR EXISTS (
                    SELECT 1 FROM membership m WHERE m.user_id = session.user_id AND m.building_id = session.active_building_id)));
CREATE POLICY session_device_revoke ON session FOR UPDATE
  USING (app_role() = 'building_manager' AND device_id IN (SELECT id FROM guard_device))
  WITH CHECK (app_role() = 'building_manager' AND device_id IN (SELECT id FROM guard_device));
CREATE POLICY otp_owner ON otp_challenge
  USING (user_id = app_user()) WITH CHECK (user_id = app_user());

-- auth_token: created by a manager (or platform admin) for people of their building; used through definer functions.
CREATE POLICY auth_token_scope ON auth_token
  USING ((app_role() = 'building_manager' AND building_id = app_building()) OR app_role() = 'platform_admin')
  WITH CHECK ((app_role() = 'building_manager' AND building_id = app_building()) OR app_role() = 'platform_admin');

-- Company-scoped operational tables.
CREATE POLICY vehicle_scope ON vehicle
  USING (app_in_building(building_id) AND app_company_ok(company_id))
  WITH CHECK (app_in_building(building_id) AND app_company_ok(company_id));
CREATE POLICY occupancy_scope ON company_occupancy
  USING (app_in_building(building_id) AND app_company_ok(company_id))
  WITH CHECK (app_in_building(building_id) AND app_company_ok(company_id));
CREATE POLICY visitor_pass_scope ON visitor_pass
  USING (app_in_building(building_id) AND app_company_ok(company_id))
  WITH CHECK (app_in_building(building_id) AND app_company_ok(company_id));
CREATE POLICY access_request_scope ON access_request
  USING (app_in_building(building_id) AND app_company_ok(company_id))
  WITH CHECK (app_in_building(building_id) AND app_company_ok(company_id));
CREATE POLICY csv_import_scope ON csv_import
  USING (app_in_building(building_id) AND app_role() IN ('building_manager', 'company_admin') AND app_company_ok(company_id))
  WITH CHECK (app_in_building(building_id) AND app_role() IN ('building_manager', 'company_admin') AND app_company_ok(company_id));

-- approval_token: managers see all in the building, a company admin only tokens addressed to them, guards none
-- (they may create them when they raise a request).
CREATE POLICY approval_token_read ON approval_token FOR SELECT
  USING (app_in_building(building_id) AND (app_role() = 'building_manager' OR recipient_user_id = app_user()));
CREATE POLICY approval_token_insert ON approval_token FOR INSERT
  WITH CHECK (app_in_building(building_id) AND app_role() IN ('building_manager', 'guard'));
CREATE POLICY approval_token_update ON approval_token FOR UPDATE
  USING (app_in_building(building_id) AND (app_role() = 'building_manager' OR recipient_user_id = app_user()))
  WITH CHECK (app_in_building(building_id) AND (app_role() = 'building_manager' OR recipient_user_id = app_user()));

-- gate_event: building-wide for managers and guards; a company admin sees events whose basis is theirs.
CREATE POLICY gate_event_read ON gate_event FOR SELECT
  USING (app_in_building(building_id) AND (
           app_role() IN ('building_manager', 'guard')
           OR EXISTS (SELECT 1 FROM vehicle v WHERE v.id = gate_event.vehicle_id)
           OR EXISTS (SELECT 1 FROM visitor_pass p WHERE p.id = gate_event.visitor_pass_id)
           OR EXISTS (SELECT 1 FROM access_request r WHERE r.id = gate_event.access_request_id)));
CREATE POLICY gate_event_insert ON gate_event FOR INSERT
  WITH CHECK (app_in_building(building_id) AND app_role() IN ('building_manager', 'guard'));

CREATE POLICY plate_read_scope ON plate_read
  USING (app_in_building(building_id) AND app_role() IN ('building_manager', 'guard'))
  WITH CHECK (app_in_building(building_id) AND app_role() IN ('building_manager', 'guard'));

CREATE POLICY notification_read ON notification FOR SELECT
  USING (app_in_building(building_id) AND (app_role() = 'building_manager' OR user_id = app_user()));
CREATE POLICY notification_insert ON notification FOR INSERT
  WITH CHECK (app_in_building(building_id) AND app_role() IN ('building_manager', 'guard', 'company_admin'));
CREATE POLICY notification_update ON notification FOR UPDATE
  USING (app_in_building(building_id) AND (app_role() = 'building_manager' OR user_id = app_user()))
  WITH CHECK (app_in_building(building_id) AND (app_role() = 'building_manager' OR user_id = app_user()));

CREATE POLICY blocklist_read ON blocklist_entry FOR SELECT
  USING (app_in_building(building_id) AND app_role() IN ('building_manager', 'guard'));
CREATE POLICY blocklist_write ON blocklist_entry FOR INSERT
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');
CREATE POLICY blocklist_update ON blocklist_entry FOR UPDATE
  USING (app_in_building(building_id) AND app_role() = 'building_manager')
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');
CREATE POLICY blocklist_delete ON blocklist_entry FOR DELETE
  USING (app_in_building(building_id) AND app_role() = 'building_manager');

-- audit_log: a manager reads their building's log; any signed-in or anonymous request may append a row for its
-- own building (or a row with no building, for example a failed login). Nobody updates.
CREATE POLICY audit_read ON audit_log FOR SELECT
  USING (app_in_building(building_id) AND app_role() = 'building_manager');
CREATE POLICY audit_insert ON audit_log FOR INSERT
  WITH CHECK (building_id IS NULL OR building_id = app_building());
-- The retention job: rows past 24 months, or rows of a building that no longer exists for over a day (sandbox).
CREATE POLICY audit_retention_delete ON audit_log FOR DELETE TO audit_retention
  USING (at < now() - interval '24 months'
         OR (at < now() - interval '1 day' AND building_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM building b WHERE b.id = audit_log.building_id)));
CREATE POLICY audit_retention_read ON audit_log FOR SELECT TO audit_retention USING (true);
CREATE POLICY audit_retention_building ON building FOR SELECT TO audit_retention USING (true);

-- ---------------------------------------------------------------------------------------------
-- 6. Privileges. Revoke everything first, then grant only what each role needs.
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;

-- app_rw: normal DML on tenant tables; nothing on sandbox; never password hashes; audit insert+select only;
-- no delete on organisation, building, sandbox; gate_event is append-only for the app.
GRANT SELECT, INSERT, UPDATE ON organisation, building TO app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON gate, company, membership, guard_device, session, otp_challenge, auth_token,
  vehicle, company_occupancy, visitor_pass, access_request, approval_token, plate_read, notification,
  blocklist_entry, csv_import TO app_rw;
GRANT SELECT, INSERT ON gate_event, audit_log TO app_rw;
GRANT SELECT (id, sandbox_id, email, phone_e164, display_name, mfa_enabled, status, created_at, updated_at)
  ON "user" TO app_rw;
GRANT INSERT (id, email, phone_e164, display_name, status) ON "user" TO app_rw;
-- Password and second-factor changes go through definer functions (added with the auth work).
GRANT UPDATE (phone_e164, display_name, status) ON "user" TO app_rw;

-- app_worker: cross-tenant jobs. It bypasses RLS but column grants still keep password hashes out of reach.
GRANT SELECT, INSERT, UPDATE, DELETE ON sandbox, organisation, building, gate, company, membership, guard_device,
  session, otp_challenge, auth_token, vehicle, company_occupancy, visitor_pass, access_request, approval_token,
  gate_event, plate_read, notification, blocklist_entry, csv_import TO app_worker;
GRANT SELECT, INSERT ON audit_log TO app_worker;
GRANT SELECT (id, sandbox_id, email, phone_e164, display_name, mfa_enabled, status, created_at, updated_at)
  ON "user" TO app_worker;
GRANT DELETE ON "user" TO app_worker;

-- audit_retention: select and delete on the log (policies narrow the rows), nothing else.
GRANT SELECT, DELETE ON audit_log TO audit_retention;
GRANT SELECT (id) ON building TO audit_retention;

-- ---------------------------------------------------------------------------------------------
-- 7. SECURITY DEFINER functions for paths with no tenant context yet (doc 03 section 3.3).
--    Fixed search_path, return only the columns needed, executable by app_rw only.
-- ---------------------------------------------------------------------------------------------
GRANT SELECT ON "user", membership, session, guard_device, approval_token, access_request, visitor_pass, auth_token
  TO app_definer;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user','membership','session','guard_device','approval_token','access_request','visitor_pass','auth_token']
  LOOP
    EXECUTE format('CREATE POLICY definer_read ON %I FOR SELECT TO app_definer USING (true)', t);
  END LOOP;
END $$;

-- Login: returns the password hash. Only this function ever reads it for the app.
CREATE FUNCTION auth_lookup_user(p_email text)
RETURNS TABLE (id uuid, password_hash text, status user_status, mfa_enabled boolean, memberships jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.password_hash, u.status, u.mfa_enabled,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('building_id', m.building_id, 'company_id', m.company_id, 'role', m.role))
                   FROM membership m WHERE m.user_id = u.id), '[]'::jsonb)
  FROM "user" u WHERE u.email = lower(p_email)
$$;

-- Cookie to identity: the one lookup that must run before any context exists.
CREATE FUNCTION resolve_session(p_token_hash text)
RETURNS TABLE (session_id uuid, user_id uuid, device_id uuid, active_building_id uuid, expires_at timestamptz,
               revoked_at timestamptz, user_status user_status, role membership_role, company_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.id, s.user_id, s.device_id, s.active_building_id, s.expires_at, s.revoked_at, u.status, m.role, m.company_id
  FROM session s
  JOIN "user" u ON u.id = s.user_id
  LEFT JOIN membership m ON m.user_id = s.user_id AND m.building_id = s.active_building_id
  WHERE s.token_hash = p_token_hash
$$;

-- Device key to device: guard phones send their key with every request.
CREATE FUNCTION resolve_device(p_key_hmac text)
RETURNS TABLE (device_id uuid, building_id uuid, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT d.id, d.building_id, d.revoked_at FROM guard_device d WHERE d.key_hmac = p_key_hmac
$$;

CREATE FUNCTION resolve_approval_token(p_token_hash text)
RETURNS TABLE (token_id uuid, access_request_id uuid, building_id uuid, company_id uuid, recipient_user_id uuid,
               expires_at timestamptz, used_at timestamptz, request_status request_status)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.access_request_id, t.building_id, r.company_id, t.recipient_user_id, t.expires_at, t.used_at, r.status
  FROM approval_token t JOIN access_request r ON r.id = t.access_request_id AND r.building_id = t.building_id
  WHERE t.token_hash = p_token_hash
$$;

CREATE FUNCTION resolve_pass_token(p_token_hash text)
RETURNS TABLE (pass_id uuid, building_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.id, p.building_id FROM visitor_pass p WHERE p.token_hash = p_token_hash
$$;

CREATE FUNCTION resolve_auth_token(p_token_hash text, p_kind auth_token_kind)
RETURNS TABLE (token_id uuid, user_id uuid, building_id uuid, expires_at timestamptz, used_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.id, a.user_id, a.building_id, a.expires_at, a.used_at
  FROM auth_token a WHERE a.token_hash = p_token_hash AND a.kind = p_kind
$$;

-- Ownership transfer needs CREATE on the schema for the new owner. Held only for this step.
GRANT CREATE ON SCHEMA public TO app_definer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['auth_lookup_user(text)', 'resolve_session(text)', 'resolve_device(text)',
    'resolve_approval_token(text)', 'resolve_pass_token(text)', 'resolve_auth_token(text, auth_token_kind)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_rw', f);
  END LOOP;
END $$;
REVOKE CREATE ON SCHEMA public FROM app_definer;
