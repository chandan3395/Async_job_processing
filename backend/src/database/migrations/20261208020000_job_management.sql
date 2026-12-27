-- Additive fields required by the agreed management APIs; preserve all history.
ALTER TABLE public.jobs ADD COLUMN schedule_version INTEGER NOT NULL DEFAULT 0 CHECK (schedule_version >= 0);
ALTER TABLE public.job_replays ADD COLUMN idempotency_key TEXT;
ALTER TABLE public.job_replays ADD COLUMN request_fingerprint TEXT;
ALTER TABLE public.job_replays ADD CONSTRAINT replay_request_identity_check CHECK (
  (idempotency_key IS NULL AND request_fingerprint IS NULL) OR
  (idempotency_key IS NOT NULL AND btrim(idempotency_key) <> '' AND request_fingerprint IS NOT NULL AND btrim(request_fingerprint) <> '')
);
CREATE UNIQUE INDEX replay_request_identity_uq ON public.job_replays(dlq_entry_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE public.dlq_entries ADD COLUMN discard_reason TEXT;
