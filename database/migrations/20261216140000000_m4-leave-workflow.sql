-- M4: leave workflow state, idempotency keys and the notification outbox (ADR-002, ADR-009).
-- These tables hold workflow state only. HRIS-owned data (balances, employee profiles,
-- approval history) is never copied here. A draft is the user's request before it reaches
-- the HRIS; once submitted only its HRIS ID is the reference of record. Free-text comments
-- are held only while a request waits for HR review (decision M4-3) and cleared afterwards.
-- Runtime role `hr_app`: SELECT/INSERT/UPDATE (DELETE only on idempotency keys, to release a
-- key after a transient failure).

-- Up Migration
CREATE TABLE hr.leave_draft (
  draft_id         uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_oid        text         NOT NULL CHECK (owner_oid ~ '^[0-9a-f-]{36}$'),
  employee_id      text         NOT NULL CHECK (employee_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  leave_type_id    text         NOT NULL CHECK (leave_type_id ~ '^[a-z][a-z0-9_]{0,31}$'),
  start_date       date         NOT NULL,
  end_date         date         NOT NULL,
  partial_day      text         NOT NULL CHECK (partial_day IN ('none', 'first_half', 'second_half')),
  quantity         numeric(6,1) NOT NULL CHECK (quantity >= 0),
  route            text         NOT NULL CHECK (route IN ('manager', 'hr_exception', 'auto_approved')),
  exceptions       text[]       NOT NULL DEFAULT '{}'
                     CHECK (exceptions <@ ARRAY['insufficient_balance', 'retroactive', 'no_approver']::text[]),
  status           text         NOT NULL
                     CHECK (status IN ('draft', 'submitted', 'hr_review', 'hr_rejected', 'discarded')),
  hr_scope         text         NULL CHECK (hr_scope ~ '^[a-z0-9-]{1,64}$'),
  comment          text         NULL CHECK (char_length(comment) <= 500),
  hris_request_id  text         NULL CHECK (hris_request_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  decided_by_oid   text         NULL CHECK (decided_by_oid ~ '^[0-9a-f-]{36}$'),
  created_at       timestamptz  NOT NULL DEFAULT now(),
  updated_at       timestamptz  NOT NULL DEFAULT now(),
  expires_at       timestamptz  NOT NULL,
  CONSTRAINT leave_draft_dates CHECK (end_date >= start_date),
  CONSTRAINT leave_draft_comment_only_in_review CHECK (comment IS NULL OR status = 'hr_review'),
  CONSTRAINT leave_draft_submitted_has_reference
    CHECK ((status = 'submitted') = (hris_request_id IS NOT NULL)),
  CONSTRAINT leave_draft_review_has_scope CHECK (status <> 'hr_review' OR hr_scope IS NOT NULL)
);
COMMENT ON TABLE hr.leave_draft IS
  'Leave requests before they reach the HRIS (draft, HR exception review). Workflow state only.';
CREATE INDEX leave_draft_owner_idx ON hr.leave_draft (owner_oid, created_at DESC);
CREATE INDEX leave_draft_review_idx ON hr.leave_draft (hr_scope, created_at) WHERE status = 'hr_review';
CREATE UNIQUE INDEX leave_draft_hris_request_idx ON hr.leave_draft (hris_request_id)
  WHERE hris_request_id IS NOT NULL;

CREATE TABLE hr.idempotency_key (
  actor_oid      text        NOT NULL CHECK (actor_oid ~ '^[0-9a-f-]{36}$'),
  idem_key       text        NOT NULL CHECK (idem_key ~ '^[A-Za-z0-9_.:-]{8,128}$'),
  operation      text        NOT NULL CHECK (operation ~ '^[a-z][a-z0-9_.-]{0,63}$'),
  request_hash   text        NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  state          text        NOT NULL CHECK (state IN ('in_progress', 'completed')),
  status_code    smallint    NULL CHECK (status_code BETWEEN 200 AND 599),
  result_type    text        NULL CHECK (result_type ~ '^[a-z][a-z0-9_]{0,31}$'),
  result_id      text        NULL CHECK (result_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  reason         text        NULL CHECK (reason ~ '^[a-z][a-z0-9_]{0,63}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  completed_at   timestamptz NULL,
  PRIMARY KEY (actor_oid, idem_key),
  CONSTRAINT idempotency_completed_has_status
    CHECK ((state = 'completed') = (status_code IS NOT NULL AND completed_at IS NOT NULL))
);
COMMENT ON TABLE hr.idempotency_key IS
  'Idempotency-Key records (ADR-009). Stores a reference to the result, never the response body.';
CREATE INDEX idempotency_key_created_idx ON hr.idempotency_key (created_at);

CREATE TABLE hr.outbox_event (
  seq              bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id         uuid        NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  event_type       text        NOT NULL CHECK (event_type IN (
                     'leave.approval_requested', 'leave.submitted', 'leave.auto_approved',
                     'leave.approved', 'leave.rejected', 'leave.information_requested',
                     'leave.cancelled', 'leave.exception_raised', 'leave.exception_rejected')),
  recipient_kind   text        NOT NULL CHECK (recipient_kind IN ('employee', 'hr_queue')),
  recipient_ref    text        NOT NULL CHECK (recipient_ref ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  leave_request_id text        NULL CHECK (leave_request_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$'),
  draft_id         uuid        NULL,
  correlation_id   text        NOT NULL CHECK (correlation_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  available_at     timestamptz NOT NULL DEFAULT now(),
  dispatched_at    timestamptz NULL,
  attempts         integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error       text        NULL CHECK (last_error ~ '^[a-z][a-z0-9_]{0,63}$'),
  CONSTRAINT outbox_event_has_subject CHECK (leave_request_id IS NOT NULL OR draft_id IS NOT NULL)
);
COMMENT ON TABLE hr.outbox_event IS
  'Notifications to deliver (transactional outbox). IDs and event types only; no content.';
CREATE INDEX outbox_event_pending_idx ON hr.outbox_event (available_at, seq) WHERE dispatched_at IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hr_app') THEN
    GRANT SELECT, INSERT, UPDATE ON hr.leave_draft TO hr_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON hr.idempotency_key TO hr_app;
    GRANT SELECT, INSERT, UPDATE ON hr.outbox_event TO hr_app;
  ELSE
    RAISE NOTICE 'Role hr_app not found; grants skipped (provision it, then re-run grants).';
  END IF;
END
$$;

-- Down Migration
DROP TABLE hr.outbox_event;
DROP TABLE hr.idempotency_key;
DROP TABLE hr.leave_draft;
