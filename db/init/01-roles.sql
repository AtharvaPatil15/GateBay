-- Local development roles (doc 03 section 3.1). Runs once when the docker volume is created.
-- Passwords are development-only values from .env.example. Real deployments use secrets from the host.
-- Stage 1 adds app_worker, app_definer, audit_retention and support_ro.

CREATE ROLE app_migrate LOGIN PASSWORD 'gatebay_dev_only' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE app_rw      LOGIN PASSWORD 'gatebay_dev_only' NOSUPERUSER NOBYPASSRLS;

GRANT CONNECT ON DATABASE gatebay TO app_migrate, app_rw;
ALTER SCHEMA public OWNER TO app_migrate;
GRANT USAGE ON SCHEMA public TO app_rw;

-- Anything app_migrate creates later is usable by app_rw only through explicit grants in migrations.
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrate IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;
