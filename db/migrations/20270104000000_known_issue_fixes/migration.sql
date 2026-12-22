-- Known issues 11, 16 and 32.

-- 11. A vehicle that is switched off keeps the moment it was switched off, so a retention rule can tell how long it
-- has been inactive. The database sets it, so no code path can forget. Vehicles switched off before this migration
-- keep NULL, which means "unknown, treat as old".
ALTER TABLE vehicle ADD COLUMN deactivated_at timestamptz;

CREATE FUNCTION vehicle_set_deactivated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT NEW.active AND (TG_OP = 'INSERT' OR OLD.active) THEN
    NEW.deactivated_at := now();
  ELSIF NEW.active THEN
    NEW.deactivated_at := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vehicle_deactivated_at BEFORE INSERT OR UPDATE OF active ON vehicle
  FOR EACH ROW EXECUTE FUNCTION vehicle_set_deactivated_at();

-- 16. A person who changes or removes a membership leaves an audit row, even through direct SQL as the web role.
-- Only changes made inside a signed-in context are recorded (app.user_id is set); the worker's clean-up of whole
-- sandboxes is not a person's action and would only be noise.
CREATE FUNCTION membership_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_actor uuid := nullif(current_setting('app.user_id', true), '')::uuid;
BEGIN
  IF v_actor IS NULL THEN RETURN COALESCE(NEW, OLD); END IF;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
    VALUES (OLD.building_id, 'USER', v_actor, 'membership.removed', 'user', OLD.user_id,
            jsonb_build_object('role', OLD.role, 'company_id', OLD.company_id));
    RETURN OLD;
  END IF;
  IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.role IS DISTINCT FROM OLD.role THEN
    INSERT INTO audit_log (building_id, actor_kind, actor_id, action, subject_type, subject_id, detail)
    VALUES (NEW.building_id, 'USER', v_actor, 'membership.changed', 'user', NEW.user_id,
            jsonb_build_object('role_from', OLD.role, 'role_to', NEW.role,
                               'company_from', OLD.company_id, 'company_to', NEW.company_id));
  END IF;
  RETURN NEW;
END $$;
-- Ownership transfer needs CREATE on the schema for the new owner. Held only for this step.
GRANT CREATE ON SCHEMA public TO app_definer;
ALTER FUNCTION membership_audit() OWNER TO app_definer;
REVOKE CREATE ON SCHEMA public FROM app_definer;
CREATE TRIGGER membership_audit AFTER UPDATE OR DELETE ON membership
  FOR EACH ROW EXECUTE FUNCTION membership_audit();

-- 32. The web role may only mark a notification read. Creating one still happens in its own transaction (queue
-- helpers), but it can no longer rewrite the text, the address or the status of one that exists.
REVOKE UPDATE ON notification FROM app_rw;
GRANT UPDATE (read_at) ON notification TO app_rw;
