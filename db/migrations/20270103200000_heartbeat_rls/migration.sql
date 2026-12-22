-- Every table keeps row level security, even the one that holds no tenant data (a single heartbeat row).
ALTER TABLE worker_heartbeat ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_heartbeat FORCE ROW LEVEL SECURITY;
CREATE POLICY heartbeat_read ON worker_heartbeat FOR SELECT TO app_rw, app_worker USING (true);
CREATE POLICY heartbeat_write ON worker_heartbeat FOR UPDATE TO app_worker USING (true) WITH CHECK (true);
