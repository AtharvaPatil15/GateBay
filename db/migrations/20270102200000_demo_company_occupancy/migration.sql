-- A new company gets its occupancy counter from a trigger that runs as the creating role. The sandbox builder
-- (a definer function) creates companies, so its owner needs to add that row.
GRANT INSERT ON company_occupancy TO app_definer;
CREATE POLICY demo_definer_insert ON company_occupancy FOR INSERT TO app_definer WITH CHECK (true);
