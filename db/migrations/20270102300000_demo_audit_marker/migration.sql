-- Narrows the sandbox audit cleanup. The first version let the retention role delete the audit rows of any building
-- that no longer exists, at once. The existing rule keeps those rows for a day; sandboxes need to go sooner, so
-- instead the worker leaves a marker row ('demo.sandbox_deleted') for the building before it deletes the sandbox,
-- and only buildings that are gone AND carry that marker may be cleaned straight away.
DROP POLICY audit_retention_gone_building ON audit_log;
CREATE POLICY audit_retention_marked_building ON audit_log FOR DELETE TO audit_retention
  USING (building_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM building b WHERE b.id = audit_log.building_id)
         AND EXISTS (SELECT 1 FROM audit_log m WHERE m.building_id = audit_log.building_id AND m.action = 'demo.sandbox_deleted'));
