-- M2: append-only audit log (ADR-009).
-- Holds identifiers, codes and allow-listed metadata only: no names, emails, free text,
-- tokens or request content. Append-only is enforced twice: the runtime role `hr_app` is
-- granted INSERT and SELECT only, and triggers refuse UPDATE, DELETE and TRUNCATE for every
-- role, including the owner. (An owner can still drop the triggers with DDL; shipping the
-- log to an external immutable store is an M8 item.)
-- NOTE: the down migration drops the table and therefore the audit history. Never roll
-- this migration back outside local development.

-- Up Migration
CREATE TABLE hr.audit_event (
  seq                bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id                 uuid        NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  occurred_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id           text        NULL CHECK (actor_id ~ '^[0-9a-f-]{36}$'),
  actor_type         text        NOT NULL CHECK (actor_type IN ('user', 'anonymous', 'system')),
  action             text        NOT NULL CHECK (action ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  entity_type        text        NOT NULL CHECK (entity_type ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  entity_id          text        NULL CHECK (entity_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  result             text        NOT NULL
                       CHECK (result IN ('allowed', 'denied', 'rejected', 'succeeded', 'failed')),
  correlation_id     text        NOT NULL CHECK (correlation_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  metadata_redacted  jsonb       NOT NULL DEFAULT '{}'::jsonb
                       CHECK (jsonb_typeof(metadata_redacted) = 'object'
                              AND octet_length(metadata_redacted::text) <= 2048),
  CONSTRAINT audit_event_user_has_actor CHECK (actor_type <> 'user' OR actor_id IS NOT NULL)
);
COMMENT ON TABLE hr.audit_event IS
  'Append-only audit log (ADR-009). No personal content; identifiers and codes only.';

CREATE INDEX audit_event_occurred_at_idx ON hr.audit_event (occurred_at);
CREATE INDEX audit_event_actor_idx ON hr.audit_event (actor_id, seq) WHERE actor_id IS NOT NULL;
CREATE INDEX audit_event_correlation_idx ON hr.audit_event (correlation_id);

CREATE FUNCTION hr.audit_event_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'hr.audit_event is append-only (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;
REVOKE ALL ON FUNCTION hr.audit_event_append_only() FROM PUBLIC;

CREATE TRIGGER audit_event_no_update_delete
  BEFORE UPDATE OR DELETE ON hr.audit_event
  FOR EACH ROW EXECUTE FUNCTION hr.audit_event_append_only();
CREATE TRIGGER audit_event_no_truncate
  BEFORE TRUNCATE ON hr.audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION hr.audit_event_append_only();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hr_app') THEN
    GRANT INSERT, SELECT ON hr.audit_event TO hr_app;
  ELSE
    RAISE NOTICE 'Role hr_app not found; grants skipped (provision it, then re-run grants).';
  END IF;
END
$$;

-- Down Migration
DROP TABLE hr.audit_event;
DROP FUNCTION hr.audit_event_append_only();
