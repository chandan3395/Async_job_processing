# Email workload

`processor.js` writes deterministic local simulation artifacts by default, or posts `{to,subject,text}` to an explicitly configured HTTP email gateway. `src/workers/email.js` is the independent process. Validation is shared at `src/modules/jobs/validation.js`; leases/retries are handled by the worker runtime. Local mode does not send email.
