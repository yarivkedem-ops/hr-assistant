-- M1: workflow store foundation (ADR-002).
-- The `hr` schema holds ONLY workflow state, correlation/external IDs, queues and audit.
-- It must never hold a copy of HRIS-owned data (employees, balances, hierarchy).
-- Role convention: `hr_app` is the runtime role (provisioned outside migrations; DML only,
-- granted per table). Migrations run as the schema owner role.

-- Up Migration
CREATE SCHEMA hr;
COMMENT ON SCHEMA hr IS 'HR Assistant workflow store. No copy of HRIS-owned data (ADR-002).';
REVOKE ALL ON SCHEMA hr FROM PUBLIC;

-- Single-row data-environment marker. The API refuses readiness unless this matches its
-- configured data mode, so a mock-data build can never be pointed at a non-mock database.
CREATE TABLE hr.data_environment (
  id          smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data_mode   text        NOT NULL CHECK (data_mode IN ('MOCK')),
  note        text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO hr.data_environment (data_mode, note)
VALUES ('MOCK', 'DEMO DATA - NOT CONNECTED TO COMPANY HR SYSTEM');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hr_app') THEN
    GRANT USAGE ON SCHEMA hr TO hr_app;
    GRANT SELECT ON hr.data_environment TO hr_app;
  ELSE
    RAISE NOTICE 'Role hr_app not found; grants skipped (provision it, then re-run grants).';
  END IF;
END
$$;

-- Down Migration
DROP TABLE hr.data_environment;
DROP SCHEMA hr;
