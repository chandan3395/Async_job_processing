# Deployment handoff

Deployment and remote push are on hold at the user's request. Local tests do not establish remote connectivity, inbox delivery or a successful GitHub Actions run.

## Configuration to supply locally

Use an ignored `.env` file or environment variables. Never commit credentials. Optional CA files belong under ignored `certs/` and must be mounted into containers explicitly.

- Repository: set the intended Git remote URL when ready to push.
- PostgreSQL: host, port, database, user, password; enable POSTGRES_TLS for a TLS-enabled server. Set POSTGRES_TLS_CA_FILE if a private CA is required.
- Redis: host, port, database, username/password when required; enable REDIS_TLS for a TLS endpoint. Optional REDIS_TLS_CA_FILE supports private CAs.
- Email: use EMAIL_MODE=resend with RESEND_API_KEY and EMAIL_FROM. The example sender onboarding@resend.dev is for testing with Resend's recipient restrictions. Use a verified domain for production. Resend retains idempotency keys for 24 hours, and later retries can duplicate delivery. Alternatively use EMAIL_MODE=http with EMAIL_HTTP_URL and optional EMAIL_HTTP_TOKEN, or EMAIL_MODE=local for simulation.
- Webhooks: exact WEBHOOK_ALLOWED_ORIGINS and an explicitly approved test destination. Receivers must implement the idempotency header to suppress duplicate effects.
- Set NODE_ENV=production for remote operation. Private HTTP provider exceptions are disabled in production. The unauthenticated API is intended for a private/controlled environment.

The existing Compose overlay is for the bundled local PostgreSQL and Redis: it overrides their hostnames/ports. For managed remote services, configure the Node processes or deployment-specific container environment instead of assuming that overlay points remotely.

## Release sequence after authorization

1. Confirm remote destination, provider contract and approved test recipient; keep credentials outside source control.
2. Run npm --prefix backend ci, npm --prefix backend test and npm --prefix backend run test:integration against disposable local test databases/Redis prefixes. Integration tests need CREATEDB and must not use a production database role.
3. Run npm --prefix backend run db:migrate against the deployment database. There are three migrations; the newest retry timestamp is required before starting this source version. Repeated runs skip applied migrations.
4. Start the API, publisher and three workers with the deployment configuration. Validate npm --prefix backend run db:check, npm --prefix backend run redis:check and npm --prefix backend run health:check. Verify the API readiness endpoint independently.
5. Submit an approved test email and webhook; record provider acceptance separately from actual delivery. Repeat the same submission key and check that it returns the same job. Verify that remote TLS/authentication failures fail closed.
6. Push the local commit to the approved repository, then inspect the resulting GitHub Actions run. Do not report CI success until a completed remote run is observed.

The previous local containers may still use an older image/schema. No image rebuild, live migration, push or deployment is performed by merely editing `.env`. Ask to deploy when the settings are ready.
