-- Leave status sync (ADR-012 case 2): requests this app sent to the HRIS and that still wait
-- for a decision there. A periodic job reads their status from the HRIS (the system of
-- record) and notifies the employee when it changes. Only IDs and the last seen status are
-- kept; nothing else from the HRIS is copied. A row is closed once the status is final.
-- Runtime role `hr_app`: SELECT/INSERT/UPDATE.

-- Up Migration
CREATE TABLE hr.leave_status_watch (
  leave_request_id text        PRIMARY KEY CHECK (leave_request_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  employee_id      text        NOT NULL CHECK (employee_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  last_status      text        NOT NULL CHECK (last_status IN (
                     'pending_approval', 'needs_information', 'approved', 'rejected', 'cancelled')),
  next_check_at    timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  closed_at        timestamptz NULL,
  CONSTRAINT leave_status_watch_final_is_closed
    CHECK (last_status IN ('pending_approval', 'needs_information') OR closed_at IS NOT NULL)
);
COMMENT ON TABLE hr.leave_status_watch IS
  'HRIS leave requests awaiting a decision, polled for status changes. IDs and status only.';
CREATE INDEX leave_status_watch_due_idx ON hr.leave_status_watch (next_check_at)
  WHERE closed_at IS NULL;

ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_event_type_check;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_event_type_check CHECK (event_type IN (
  'leave.approval_requested', 'leave.submitted', 'leave.auto_approved', 'leave.approved',
  'leave.rejected', 'leave.information_requested', 'leave.cancelled', 'leave.exception_raised',
  'leave.exception_rejected', 'leave.cancelled_in_hris',
  'onboarding.case_opened', 'onboarding.task_due_soon', 'onboarding.task_overdue',
  'onboarding.case_completed'));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hr_app') THEN
    GRANT SELECT, INSERT, UPDATE ON hr.leave_status_watch TO hr_app;
  ELSE
    RAISE NOTICE 'Role hr_app not found; grants skipped (provision it, then re-run grants).';
  END IF;
END
$$;

-- Down Migration
DELETE FROM hr.outbox_event WHERE event_type = 'leave.cancelled_in_hris';
ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_event_type_check;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_event_type_check CHECK (event_type IN (
  'leave.approval_requested', 'leave.submitted', 'leave.auto_approved', 'leave.approved',
  'leave.rejected', 'leave.information_requested', 'leave.cancelled', 'leave.exception_raised',
  'leave.exception_rejected',
  'onboarding.case_opened', 'onboarding.task_due_soon', 'onboarding.task_overdue',
  'onboarding.case_completed'));
DROP TABLE hr.leave_status_watch;
