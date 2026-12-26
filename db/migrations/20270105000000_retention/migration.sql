-- Retention jobs (doc 03 section 7). No new table, column, function or privilege: the worker role already has the DML
-- the jobs need, and audit rows are deleted by audit_retention under the policies that exist.
--
-- Deleting a gate event empties plate_read.gate_event_id, and deleting a vehicle empties gate_event.vehicle_id.
-- Without these indexes each deleted row would scan the whole referencing table.
CREATE INDEX plate_read_event_idx ON plate_read (gate_event_id) WHERE gate_event_id IS NOT NULL;
CREATE INDEX gate_event_vehicle_idx ON gate_event (vehicle_id) WHERE vehicle_id IS NOT NULL;
