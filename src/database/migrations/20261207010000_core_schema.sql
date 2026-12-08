CREATE TABLE public.jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id TEXT NOT NULL CHECK (btrim(client_id) <> ''),
  job_type TEXT NOT NULL CHECK (job_type IN ('email', 'report', 'webhook')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'scheduled', 'processing', 'retrying', 'completed', 'failed', 'cancelled')),
  payload JSONB NOT NULL,
  payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version > 0),
  priority INTEGER NOT NULL DEFAULT 0 CHECK (priority >= 0),
  scheduled_at TIMESTAMPTZ,
  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  UNIQUE (id, client_id),
  CHECK (updated_at >= created_at),
  CHECK (started_at IS NULL OR started_at >= created_at),
  CHECK (completed_at IS NULL OR completed_at >= COALESCE(started_at, created_at)),
  CHECK (cancelled_at IS NULL OR (cancelled_at >= created_at AND started_at IS NULL)),
  CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL)
);

CREATE TABLE public.idempotency_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id TEXT NOT NULL CHECK (btrim(client_id) <> ''),
  idempotency_key TEXT NOT NULL CHECK (btrim(idempotency_key) <> ''),
  request_fingerprint TEXT NOT NULL CHECK (btrim(request_fingerprint) <> ''),
  job_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '24 hours'),
  UNIQUE (client_id, idempotency_key),
  FOREIGN KEY (job_id, client_id) REFERENCES public.jobs (id, client_id),
  CHECK (expires_at = created_at + INTERVAL '24 hours')
);

CREATE TABLE public.outbox_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.jobs (id),
  event_type TEXT NOT NULL CHECK (btrim(event_type) <> ''),
  event_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'publishing', 'published', 'failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_by TEXT CHECK (btrim(locked_by) <> ''),
  locked_until TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published_at TIMESTAMPTZ,
  UNIQUE (id, job_id),
  CHECK ((locked_by IS NULL) = (locked_until IS NULL)),
  CHECK (status <> 'publishing' OR locked_by IS NOT NULL),
  CHECK (locked_until IS NULL OR locked_until > created_at),
  CHECK (published_at IS NULL OR published_at >= created_at),
  CHECK ((status = 'published') = (published_at IS NOT NULL))
);

-- Circular FKs to replays, DLQ entries and attempts are added after table creation.
CREATE TABLE public.job_replays (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.jobs (id),
  dlq_entry_id UUID NOT NULL,
  outbox_event_id UUID UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  requested_by TEXT NOT NULL CHECK (btrim(requested_by) <> ''),
  reason TEXT,
  attempt_limit INTEGER NOT NULL DEFAULT 3 CHECK (attempt_limit > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  UNIQUE (id, job_id),
  CHECK (id <> job_id),
  CHECK (started_at IS NULL OR started_at >= created_at),
  CHECK (completed_at IS NULL OR completed_at >= COALESCE(started_at, created_at)),
  FOREIGN KEY (outbox_event_id, job_id) REFERENCES public.outbox_events (id, job_id) DEFERRABLE INITIALLY IMMEDIATE
);

CREATE TABLE public.execution_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.jobs (id),
  replay_id UUID,
  -- Normalize NULL original runs so composite FKs cannot skip run validation.
  run_id UUID GENERATED ALWAYS AS (COALESCE(replay_id, job_id)) STORED,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  bullmq_job_id TEXT,
  worker_id TEXT NOT NULL CHECK (btrim(worker_id) <> ''),
  queue_name TEXT NOT NULL CHECK (btrim(queue_name) <> ''),
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'succeeded', 'failed')),
  error_class TEXT,
  error_code TEXT,
  failure_reason TEXT,
  duration_ms BIGINT CHECK (duration_ms >= 0),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMPTZ,
  UNIQUE (id, job_id, run_id),
  FOREIGN KEY (replay_id, job_id) REFERENCES public.job_replays (id, job_id) DEFERRABLE INITIALLY IMMEDIATE,
  CHECK (started_at >= created_at),
  CHECK (finished_at IS NULL OR finished_at >= started_at),
  CHECK ((status = 'processing') = (finished_at IS NULL))
);

CREATE TABLE public.job_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.jobs (id),
  replay_id UUID,
  operation_type TEXT NOT NULL CHECK (btrim(operation_type) <> ''),
  provider TEXT NOT NULL CHECK (btrim(provider) <> ''),
  provider_idempotency_key TEXT NOT NULL CHECK (btrim(provider_idempotency_key) <> ''),
  request_fingerprint TEXT NOT NULL CHECK (btrim(request_fingerprint) <> ''),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'succeeded', 'failed')),
  lease_owner TEXT CHECK (btrim(lease_owner) <> ''),
  lease_expires_at TIMESTAMPTZ,
  lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  provider_reference TEXT,
  result_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (provider, provider_idempotency_key),
  FOREIGN KEY (replay_id, job_id) REFERENCES public.job_replays (id, job_id) DEFERRABLE INITIALLY IMMEDIATE,
  CHECK ((lease_owner IS NULL) = (lease_expires_at IS NULL)),
  CHECK (lease_owner IS NULL OR lease_generation > 0),
  CHECK (status <> 'in_progress' OR lease_owner IS NOT NULL),
  CHECK (lease_expires_at IS NULL OR lease_expires_at > created_at),
  CHECK (updated_at >= created_at)
);

CREATE TABLE public.dlq_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.jobs (id),
  replay_id UUID,
  run_id UUID GENERATED ALWAYS AS (COALESCE(replay_id, job_id)) STORED,
  final_attempt_id UUID NOT NULL,
  failure_reason TEXT NOT NULL CHECK (btrim(failure_reason) <> ''),
  error_class TEXT,
  total_attempts INTEGER NOT NULL CHECK (total_attempts > 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'replayed', 'discarded')),
  moved_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMPTZ,
  UNIQUE (id, job_id),
  FOREIGN KEY (replay_id, job_id) REFERENCES public.job_replays (id, job_id) DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (final_attempt_id, job_id, run_id) REFERENCES public.execution_attempts (id, job_id, run_id) DEFERRABLE INITIALLY IMMEDIATE,
  CHECK (resolved_at IS NULL OR resolved_at >= moved_at)
);

ALTER TABLE public.job_replays ADD CONSTRAINT job_replays_dlq_fk
  FOREIGN KEY (dlq_entry_id, job_id) REFERENCES public.dlq_entries (id, job_id) DEFERRABLE INITIALLY IMMEDIATE;

CREATE TABLE public.job_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.jobs (id),
  from_status TEXT CHECK (from_status IN ('queued', 'scheduled', 'processing', 'retrying', 'completed', 'failed', 'cancelled')),
  to_status TEXT NOT NULL CHECK (to_status IN ('queued', 'scheduled', 'processing', 'retrying', 'completed', 'failed', 'cancelled')),
  source TEXT NOT NULL CHECK (btrim(source) <> ''),
  attempt_id UUID,
  replay_id UUID,
  run_id UUID GENERATED ALWAYS AS (COALESCE(replay_id, job_id)) STORED,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (replay_id, job_id) REFERENCES public.job_replays (id, job_id) DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (attempt_id, job_id, run_id) REFERENCES public.execution_attempts (id, job_id, run_id) DEFERRABLE INITIALLY IMMEDIATE
);

CREATE INDEX jobs_client_created_idx ON public.jobs (client_id, created_at DESC, id);
CREATE INDEX jobs_status_created_idx ON public.jobs (status, created_at, id);
CREATE INDEX jobs_scheduled_idx ON public.jobs (scheduled_at, id) WHERE status = 'scheduled';
CREATE INDEX idempotency_expiry_idx ON public.idempotency_records (expires_at, id);
CREATE INDEX idempotency_job_idx ON public.idempotency_records (job_id);
CREATE INDEX outbox_due_idx ON public.outbox_events (next_attempt_at, created_at, id) WHERE status IN ('pending', 'failed');
CREATE INDEX outbox_lease_idx ON public.outbox_events (locked_until, id) WHERE status = 'publishing';
CREATE INDEX outbox_job_idx ON public.outbox_events (job_id, created_at);
CREATE INDEX outbox_cleanup_idx ON public.outbox_events (published_at, id) WHERE status = 'published';
CREATE UNIQUE INDEX attempts_original_number_uq ON public.execution_attempts (job_id, attempt_number) WHERE replay_id IS NULL;
CREATE UNIQUE INDEX attempts_replay_number_uq ON public.execution_attempts (replay_id, attempt_number) WHERE replay_id IS NOT NULL;
CREATE INDEX attempts_job_run_created_idx ON public.execution_attempts (job_id, run_id, created_at, id);
CREATE UNIQUE INDEX operations_original_identity_uq ON public.job_operations (job_id, operation_type, provider) WHERE replay_id IS NULL;
CREATE UNIQUE INDEX operations_replay_identity_uq ON public.job_operations (replay_id, operation_type, provider) WHERE replay_id IS NOT NULL;
CREATE INDEX operations_job_idx ON public.job_operations (job_id, created_at);
CREATE INDEX operations_lease_idx ON public.job_operations (lease_expires_at, id) WHERE status = 'in_progress';
CREATE INDEX dlq_open_idx ON public.dlq_entries (moved_at, id) WHERE status = 'open';
CREATE INDEX dlq_job_idx ON public.dlq_entries (job_id, moved_at);
CREATE INDEX dlq_replay_idx ON public.dlq_entries (replay_id) WHERE replay_id IS NOT NULL;
CREATE INDEX dlq_final_attempt_idx ON public.dlq_entries (final_attempt_id);
CREATE INDEX replays_job_created_idx ON public.job_replays (job_id, created_at, id);
CREATE INDEX replays_dlq_idx ON public.job_replays (dlq_entry_id);
CREATE INDEX history_job_time_idx ON public.job_status_history (job_id, created_at, id);
CREATE INDEX history_attempt_idx ON public.job_status_history (attempt_id) WHERE attempt_id IS NOT NULL;
CREATE INDEX history_replay_idx ON public.job_status_history (replay_id) WHERE replay_id IS NOT NULL;

-- History is append-only; transition arbitration still belongs to application logic.
CREATE FUNCTION public.reject_status_history_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'job_status_history is append-only' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER status_history_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.job_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_status_history_mutation();
