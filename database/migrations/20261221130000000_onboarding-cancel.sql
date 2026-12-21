-- Onboarding case cancellation: HR can cancel a case opened by mistake or for a hire that
-- did not go ahead. The reason is a fixed code (never free text), with who and when.
-- Tasks of a cancelled case stay as they were and get no more reminders.

-- Up Migration
ALTER TABLE hr.onboarding_case
  ADD COLUMN cancelled_at     timestamptz NULL,
  ADD COLUMN cancelled_by_oid text        NULL CHECK (cancelled_by_oid ~ '^[0-9a-f-]{36}$'),
  ADD COLUMN cancel_reason    text        NULL
    CHECK (cancel_reason IN ('opened_by_mistake', 'hire_withdrawn', 'duplicate', 'other')),
  ADD CONSTRAINT onboarding_case_cancelled CHECK (
    (status = 'cancelled')
      = (cancelled_at IS NOT NULL AND cancelled_by_oid IS NOT NULL AND cancel_reason IS NOT NULL));

ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_event_type_check;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_event_type_check CHECK (event_type IN (
  'leave.approval_requested', 'leave.submitted', 'leave.auto_approved', 'leave.approved',
  'leave.rejected', 'leave.information_requested', 'leave.cancelled', 'leave.exception_raised',
  'leave.exception_rejected', 'leave.cancelled_in_hris',
  'onboarding.case_opened', 'onboarding.task_due_soon', 'onboarding.task_overdue',
  'onboarding.case_completed', 'onboarding.case_cancelled'));

-- Down Migration
DELETE FROM hr.outbox_event WHERE event_type = 'onboarding.case_cancelled';
ALTER TABLE hr.outbox_event DROP CONSTRAINT outbox_event_event_type_check;
ALTER TABLE hr.outbox_event ADD CONSTRAINT outbox_event_event_type_check CHECK (event_type IN (
  'leave.approval_requested', 'leave.submitted', 'leave.auto_approved', 'leave.approved',
  'leave.rejected', 'leave.information_requested', 'leave.cancelled', 'leave.exception_raised',
  'leave.exception_rejected', 'leave.cancelled_in_hris',
  'onboarding.case_opened', 'onboarding.task_due_soon', 'onboarding.task_overdue',
  'onboarding.case_completed'));
-- The original schema already allows status 'cancelled', so cancelled cases are kept.
ALTER TABLE hr.onboarding_case
  DROP CONSTRAINT onboarding_case_cancelled,
  DROP COLUMN cancel_reason,
  DROP COLUMN cancelled_by_oid,
  DROP COLUMN cancelled_at;
