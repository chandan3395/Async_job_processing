# Email workload

`processor.js` writes deterministic local simulation artifacts by default, or posts `{to,subject,text}` to an explicitly configured HTTP email gateway. `src/workers/email.js` is the independent process. Validation is shared at `src/modules/jobs/validation.js`; leases/retries are handled by the worker runtime. Local mode does not send email.

With `EMAIL_MODE=resend`, set `RESEND_API_KEY` and `EMAIL_FROM`. The adapter posts to Resend and returns its email ID for storage as the operation's provider reference. Automatic retries reuse the durable operation key, while a DLQ replay gets a new key. Resend retains keys for 24 hours. Delivery can be duplicated after that window or during ambiguous failures. A concurrent idempotency conflict is retryable and a payload mismatch is permanent.
