# Queue boundary

`redis-config.js` provides producer/worker ioredis options and validates environment settings. `redis.js` centralizes lazy clients, sanitized errors, reconnection and bounded shutdown. `redis-health.js` exposes an isolated PING probe. `queues.js` defines lazy email/report/webhook queues, validates IDs/options, exposes independent health, and closes all queues before Redis.

- `getRedis()` returns the process's shared producer client. It opens a connection on first command; producer requests have a finite reconnect retry budget.
- `createRedisConnection('worker')` returns a dedicated lazy worker-compatible client with `maxRetriesPerRequest: null`. Pass the client instance to future BullMQ consumers. There is no command/socket timeout or ioredis key prefix.
- `createRedisConnection('producer')` creates a dedicated managed producer client when sharing is inappropriate.
- `checkRedis()` opens a dedicated probe, connects, verifies `PING` returns `PONG`, and disconnects in finally. Only the probe has a wall-clock deadline; worker commands are unaffected.
- `closeRedis()` closes managed clients. It tries QUIT for ready clients, then disconnects on success, timeout or failure. Offline clients disconnect immediately, stopping reconnect timers. Repeated/concurrent shutdown calls are safe.

BullMQ workers own duplicate/blocking connections: drain and close them before the shared infrastructure shutdown helper. Do not call QUIT on a shared producer while queues use it. Use `redisManager.release(client)` for a dedicated client's early cleanup. Queue IDs are caller-supplied, nonnumeric and exclude colons. The outbox uses `event-<UUID>`. Retained queue IDs are not permanent idempotency records.

Redis is optional at API startup. `/health` remains process liveness; independent infrastructure checks are available through `npm run redis:check` and `npm run db:check`. PostgreSQL remains the durable source of truth. Connection helpers do not provide exactly-once execution, durable locks or job-processing behavior.
