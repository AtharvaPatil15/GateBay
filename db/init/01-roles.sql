-- Local development roles (doc 03 section 3.1). Runs once when the docker volume is created.
-- Passwords are development-only values from .env.example. Real deployments use secrets from the host.

CREATE ROLE app_migrate     LOGIN PASSWORD 'gatebay_dev_only' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE app_rw          LOGIN PASSWORD 'gatebay_dev_only' NOSUPERUSER NOBYPASSRLS;
-- The only role that bypasses RLS: cross-tenant background jobs. Column grants still apply (no password hashes).
CREATE ROLE app_worker      LOGIN PASSWORD 'gatebay_dev_only' NOSUPERUSER BYPASSRLS;
-- Owns the SECURITY DEFINER functions. Cannot log in. RLS applies to it, via explicit read policies.
CREATE ROLE app_definer     NOLOGIN NOSUPERUSER NOBYPASSRLS;
-- The only role that may delete audit rows, and only those the retention policy allows.
CREATE ROLE audit_retention LOGIN PASSWORD 'gatebay_dev_only' NOSUPERUSER NOBYPASSRLS;
-- Reserved for a support console, and empty on purpose. The platform page reads one list through platform_buildings(), which
-- checks the caller, so views and a second login for the web app would only add a way in. A test keeps it without rights.
CREATE ROLE support_ro      NOLOGIN NOSUPERUSER NOBYPASSRLS;

-- The migration role must be a member of app_definer to hand it ownership of functions.
GRANT app_definer TO app_migrate;

GRANT CONNECT ON DATABASE gatebay TO app_migrate, app_rw, app_worker, audit_retention;
ALTER SCHEMA public OWNER TO app_migrate;
GRANT USAGE ON SCHEMA public TO app_rw, app_worker, app_definer, audit_retention;

-- Anything app_migrate creates later is usable by other roles only through explicit grants in migrations.
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrate IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;
