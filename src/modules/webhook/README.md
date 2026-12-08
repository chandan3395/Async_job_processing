# Webhook workload

`processor.js` POSTs JSON to a configured allowlisted origin with a stable provider idempotency header. Shared HTTP code enforces HTTPS/public addresses, DNS pinning, response-size limits, abort signals and no redirects. A development-only flag enables local test targets. `src/workers/webhook.js` is the independent process. Receiver support is required for external idempotency guarantees.
