-- Queue delivery may be duplicated or recovered after Redis data loss.
-- Keep retry eligibility with durable operation ownership, not just queue state.
ALTER TABLE public.job_operations ADD COLUMN next_attempt_at TIMESTAMPTZ;
ALTER TABLE public.job_operations ADD CONSTRAINT operation_retry_time_check
  CHECK (next_attempt_at IS NULL OR next_attempt_at >= created_at);
