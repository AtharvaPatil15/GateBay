-- Found while building the vehicle and company services: several policies were written as one policy for all
-- commands, so their USING clause also decided who may DELETE, and the role check sat only in WITH CHECK.
-- A guard could delete companies and gates, and write vehicles. Split them by command and by role.

-- company: managers write (name, bay limit, status); everyone in the building reads their own; nobody deletes.
DROP POLICY company_scope ON company;
CREATE POLICY company_read ON company FOR SELECT USING (app_in_building(building_id) AND app_company_ok(id));
CREATE POLICY company_insert ON company FOR INSERT WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');
CREATE POLICY company_update ON company FOR UPDATE
  USING (app_in_building(building_id) AND app_role() = 'building_manager')
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');
REVOKE DELETE ON company FROM app_rw;
REVOKE UPDATE ON company FROM app_rw;
GRANT UPDATE (name, bay_limit, status) ON company TO app_rw;

-- gate: same shape.
DROP POLICY gate_scope ON gate;
CREATE POLICY gate_read ON gate FOR SELECT USING (app_in_building(building_id));
CREATE POLICY gate_insert ON gate FOR INSERT WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');
CREATE POLICY gate_update ON gate FOR UPDATE
  USING (app_in_building(building_id) AND app_role() = 'building_manager')
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');
REVOKE DELETE ON gate FROM app_rw;
REVOKE UPDATE ON gate FROM app_rw;
GRANT UPDATE (name) ON gate TO app_rw;

-- vehicle: everyone in scope reads; managers and company admins write within scope; no delete (a vehicle is
-- deactivated, so past gate events keep pointing at it); plate and company are fixed once created.
DROP POLICY vehicle_scope ON vehicle;
CREATE POLICY vehicle_read ON vehicle FOR SELECT USING (app_in_building(building_id) AND app_company_ok(company_id));
CREATE POLICY vehicle_insert ON vehicle FOR INSERT
  WITH CHECK (app_in_building(building_id) AND app_role() IN ('building_manager', 'company_admin') AND app_company_ok(company_id));
CREATE POLICY vehicle_update ON vehicle FOR UPDATE
  USING (app_in_building(building_id) AND app_role() IN ('building_manager', 'company_admin') AND app_company_ok(company_id))
  WITH CHECK (app_in_building(building_id) AND app_role() IN ('building_manager', 'company_admin') AND app_company_ok(company_id));
REVOKE DELETE, UPDATE ON vehicle FROM app_rw;
GRANT UPDATE (owner_name, vehicle_type, valid_until, active) ON vehicle TO app_rw;

-- company_occupancy: the trigger creates it and the worker keeps it current. The web role reads only.
DROP POLICY occupancy_scope ON company_occupancy;
CREATE POLICY occupancy_read ON company_occupancy FOR SELECT USING (app_in_building(building_id) AND app_company_ok(company_id));
CREATE POLICY occupancy_insert ON company_occupancy FOR INSERT
  WITH CHECK (app_in_building(building_id) AND app_role() = 'building_manager');
REVOKE UPDATE, DELETE ON company_occupancy FROM app_rw;

-- visitor_pass: nothing in Stage 1 writes it. Stage 3 adds definer functions for issuing and using a pass.
REVOKE INSERT, UPDATE, DELETE ON visitor_pass FROM app_rw;
