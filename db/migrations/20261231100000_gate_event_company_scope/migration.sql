-- Exits and auto-closes carry only company_id (no vehicle, pass or request), so a company admin never saw their
-- own exits. A company admin now also sees events whose company_id is their company.
DROP POLICY gate_event_read ON gate_event;
CREATE POLICY gate_event_read ON gate_event FOR SELECT
  USING (app_in_building(building_id) AND (
           app_role() IN ('building_manager', 'guard')
           OR (company_id IS NOT NULL AND app_company_ok(company_id))
           OR EXISTS (SELECT 1 FROM vehicle v WHERE v.id = gate_event.vehicle_id)
           OR EXISTS (SELECT 1 FROM visitor_pass p WHERE p.id = gate_event.visitor_pass_id)
           OR EXISTS (SELECT 1 FROM access_request r WHERE r.id = gate_event.access_request_id)));
