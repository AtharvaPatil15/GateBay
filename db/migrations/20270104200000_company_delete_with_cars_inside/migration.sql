-- Known issue 26: deleting a company that still had counted vehicles inside, or counted entries in the gate log, failed
-- on a check constraint (NOT company_counted OR company_id IS NOT NULL), because the foreign key empties company_id.
-- A row that was counted for a company at the time, whose company has since been deleted, is a valid state: the log is
-- history and must not block the delete, and it cannot be rewritten (gate_event is append-only). The checks go.
-- Counting code only touches the company's occupancy row when it exists, so a null company changes nothing there.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname
      FROM pg_constraint
     WHERE contype = 'c'
       AND conrelid IN ('vehicle_inside'::regclass, 'gate_event'::regclass)
       AND pg_get_constraintdef(oid) LIKE '%company_counted%company_id IS NOT NULL%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;
