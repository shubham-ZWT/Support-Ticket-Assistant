-- Runs once, on first creation of the database volume.
--
-- Migrations run as the superuser ("postgres"). The application connects as
-- "app_rw", a NON-superuser, so Row-Level Security policies are enforced on
-- every query. A superuser would silently bypass them.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw LOGIN PASSWORD 'app_rw_password' NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE support_assistant TO app_rw;
GRANT USAGE ON SCHEMA public TO app_rw;

-- Tables/sequences created later by migrations (run as postgres) are usable by app_rw.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app_rw;
