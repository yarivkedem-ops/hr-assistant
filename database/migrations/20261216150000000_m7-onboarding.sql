-- M7: onboarding workflow (this application's own workflow: the HRIS reports onboarding as
-- not supported, decision in M3). Holds case and task state only: who, what (a template task
-- key), when and status. Task titles come from the versioned template, not from this table.
-- No Microsoft 365 account creation, licensing or external sends happen here (ON-05): IT
-- steps are checklist items only.

-- Up Migration
CREATE TABLE hr.onboarding_case (
  case_id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id       text        NOT NULL CHECK (employee_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  hr_scope          text        NOT NULL CHECK (hr_scope ~ '^[a-z0-9-]{1,64}$'),
  template_id       text        NOT NULL CHECK (template_id ~ '^[a-z][a-z0-9-]{0,63}$'),
  template_version  integer     NOT NULL CHECK (template_version >= 1),
  start_date        date        NOT NULL,
  status            text        NOT NULL CHECK (status IN ('open', 'completed', 'cancelled')),
  created_by_oid    text        NOT NULL CHECK (created_by_oid ~ '^[0-9a-f-]{36}$'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz NULL,
  CONSTRAINT onboarding_case_completed CHECK ((status = 'completed') = (completed_at IS NOT NULL))
);
-- At most one open onboarding case per person.
CREATE UNIQUE INDEX onboarding_case_one_open_idx ON hr.onboarding_case (employee_id) WHERE status = 'open';
CREATE INDEX onboarding_case_scope_idx ON hr.onboarding_case (hr_scope, status, start_date);

CREATE TABLE hr.onboarding_task (
  task_id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id              uuid        NOT NULL REFERENCES hr.onboarding_case (case_id),
  task_key             text        NOT NULL CHECK (task_key ~ '^[a-z][a-z0-9_]{0,63}$'),
  owner_kind           text        NOT NULL CHECK (owner_kind IN ('new_hire', 'manager', 'hr', 'it')),
  -- The person responsible at creation (null for HR/IT queue tasks, or no manager).
  owner_employee_id    text        NULL CHECK (owner_employee_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  visibility           text        NOT NULL CHECK (visibility IN ('all', 'manager_hr', 'hr_only')),
  due_date             date        NOT NULL,
  status               text        NOT NULL CHECK (status IN ('open', 'done')),
  completed_by_oid     text        NULL CHECK (completed_by_oid ~ '^[0-9a-f-]{36}$'),
  completed_at         timestamptz NULL,
  reminder_sent_at     timestamptz NULL,
  overdue_notified_at  timestamptz NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onboarding_task_done CHECK ((status = 'done') = (completed_at IS NOT NULL AND completed_by_oid IS NOT NULL)),
  CONSTRAINT onboarding_task_unique_key UNIQUE (case_id, task_key)
);
CREATE INDEX onboarding_task_open_due_idx ON hr.onboarding_task (due_date) WHERE status = 'open';

-- Outbox: onboarding events and subjects.
ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_event_type_check;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_event_type_check CHECK (event_type IN (
  'leave.approval_requested', 'leave.submitted', 'leave.auto_approved', 'leave.approved',
  'leave.rejected', 'leave.information_requested', 'leave.cancelled', 'leave.exception_raised',
  'leave.exception_rejected',
  'onboarding.case_opened', 'onboarding.task_due_soon', 'onboarding.task_overdue',
  'onboarding.case_completed'));
ALTER TABLE hr.outbox_event ADD COLUMN case_id uuid NULL, ADD COLUMN task_id uuid NULL;
ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_has_subject;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_has_subject
  CHECK (leave_request_id IS NOT NULL OR draft_id IS NOT NULL OR case_id IS NOT NULL);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hr_app') THEN
    GRANT SELECT, INSERT, UPDATE ON hr.onboarding_case TO hr_app;
    GRANT SELECT, INSERT, UPDATE ON hr.onboarding_task TO hr_app;
  ELSE
    RAISE NOTICE 'Role hr_app not found; grants skipped (provision it, then re-run grants).';
  END IF;
END
$$;

-- Down Migration
DELETE FROM hr.outbox_event WHERE case_id IS NOT NULL;
ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_has_subject;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_has_subject
  CHECK (leave_request_id IS NOT NULL OR draft_id IS NOT NULL);
ALTER TABLE hr.outbox_event DROP COLUMN task_id, DROP COLUMN case_id;
ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_event_type_check;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_event_type_check CHECK (event_type IN (
  'leave.approval_requested', 'leave.submitted', 'leave.auto_approved', 'leave.approved',
  'leave.rejected', 'leave.information_requested', 'leave.cancelled', 'leave.exception_raised',
  'leave.exception_rejected'));
DROP TABLE hr.onboarding_task;
DROP TABLE hr.onboarding_case;
