import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { databaseConfig } from '../src/database/config.js';
import { getPool, closePool } from '../src/database/pool.js';
import { runMigrations } from '../src/database/migrate.js';
import { createApp } from '../src/api/app.js';
import { createJobService } from '../src/modules/jobs/service.js';
import { createPublisher } from '../src/publisher/publisher.js';
import { createManagement } from '../src/modules/jobs/management.js';
import { createMonitoring } from '../src/modules/jobs/monitoring.js';

const name = `jobs_test_${randomUUID().replaceAll('-', '')}`;
let database, server, base, created;
beforeAll(async () => {
  await getPool().query(`CREATE DATABASE "${name}"`); created = true;
  database = new pg.Pool({ ...databaseConfig(), database: name });
  await runMigrations({ database });
  const app = createApp({ jobs: createJobService(database), management: createManagement(database), databaseHealth: () => database.query('SELECT 1') });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (database) await database.end();
  if (created) await getPool().query(`DROP DATABASE "${name}"`);
  await closePool();
});
const body = { type: 'email', payload: { to: 'test@example.test', subject: 'Test', text: 'Body' } };
async function submit(key, input = body, client = 'client') {
  const response = await fetch(`${base}/api/v1/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-ID': client, 'Idempotency-Key': key }, body: JSON.stringify(input) });
  return { status: response.status, body: await response.json() };
}

test('explorer paginates scoped jobs and returns bounded execution details', async () => {
  const client = `explorer-${randomUUID()}`;
  const first = await submit(randomUUID(), body, client);
  const second = await submit(randomUUID(), body, client);
  await submit(randomUUID(), body, 'other');
  const headers = { 'X-Client-ID': client };
  const page = await (await fetch(`${base}/api/v1/jobs?limit=1&type=email&status=queued`, { headers })).json();
  expect(page.data.entries).toHaveLength(1);
  expect(page.data.pagination.hasMore).toBe(true);
  const next = await (await fetch(`${base}/api/v1/jobs?limit=1&cursor=${page.data.pagination.nextCursor}`, { headers })).json();
  expect(new Set([page.data.entries[0].jobId, next.data.entries[0].jobId])).toEqual(new Set([first.body.data.jobId, second.body.data.jobId]));
  const id = first.body.data.jobId;
  const search = await (await fetch(`${base}/api/v1/jobs?jobId=${id}`, { headers })).json();
  expect(search.data.entries[0].jobId).toBe(id);
  const details = await (await fetch(`${base}/api/v1/jobs/${id}/details`, { headers })).json();
  expect(details.data.history).toHaveLength(1);
  expect(details.data.attempts).toEqual([]);
  expect((await fetch(`${base}/api/v1/jobs/${id}/details`, { headers: { 'X-Client-ID': 'other' } })).status).toBe(404);
  expect((await fetch(`${base}/api/v1/jobs?cursor=bad`, { headers })).status).toBe(400);
  const overview = createMonitoring({ database, queueManager: { health: async () => ({}) }, redis: () => ({ scan: async () => ['0', []] }) });
  expect(await overview(client)).toMatchObject({ total: 2, counts: { queued: 2 }, dlq: { open: 0 }, workers: { available: true } });
});
test('concurrent submission commits exactly one job, key, outbox and initial history without Redis', async () => {
  const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 12 }, () => submit(key)));
  expect(results.filter((r) => r.status === 202)).toHaveLength(1);
  expect(results.filter((r) => r.status === 200)).toHaveLength(11);
  const id = results[0].body.data.jobId;
  expect(new Set(results.map((r) => r.body.data.jobId)).size).toBe(1);
  for (const table of ['idempotency_records', 'outbox_events', 'job_status_history']) {
    expect((await database.query(`SELECT count(*)::int AS count FROM ${table} WHERE job_id=$1`, [id])).rows[0].count).toBe(1);
  }
  expect((await submit(key, { ...body, priority: 1 })).status).toBe(409);
  const scoped = await fetch(`${base}/api/v1/jobs/${id}`, { headers: { 'X-Client-ID': 'other' } });
  expect(scoped.status).toBe(404);
  expect(results[0].body.data).not.toHaveProperty('payload');
});
test('expired keys can be reused and scheduled duplicate survives its scheduled time', async () => {
  const key = randomUUID(); const first = await submit(key);
  await database.query("UPDATE idempotency_records SET created_at=CURRENT_TIMESTAMP-interval '25 hours', expires_at=CURRENT_TIMESTAMP-interval '1 hour' WHERE idempotency_key=$1", [key]);
  const second = await submit(key);
  expect(second.status).toBe(202); expect(second.body.data.jobId).not.toBe(first.body.data.jobId);
  const scheduled = { ...body, scheduledAt: new Date(Date.now() + 150).toISOString() };
  const scheduledKey = randomUUID();
  expect((await submit(scheduledKey, scheduled)).body.data.status).toBe('scheduled');
  await new Promise((resolve) => setTimeout(resolve, 170));
  expect((await submit(scheduledKey, scheduled)).status).toBe(200);
  expect((await submit(randomUUID(), scheduled)).status).toBe(400);
});
test('outbox failure rolls back the whole submission transaction', async () => {
  await database.query("ALTER TABLE outbox_events ADD CONSTRAINT reject_test_event CHECK (event_type <> 'job.submit') NOT VALID");
  const before = (await database.query('SELECT count(*) FROM jobs')).rows[0].count;
  try { expect((await submit(randomUUID())).status).toBe(500); }
  finally { await database.query('ALTER TABLE outbox_events DROP CONSTRAINT reject_test_event'); }
  expect((await database.query('SELECT count(*) FROM jobs')).rows[0].count).toBe(before);
});
test('validation and health contracts are explicit', async () => {
  expect((await submit(randomUUID(), { type: 'sms', payload: {} })).status).toBe(400);
  expect((await submit(randomUUID(), { ...body, maxAttempts: 100 })).status).toBe(400);
  expect((await fetch(`${base}/health/ready`)).status).toBe(200);
  const invalid = await fetch(`${base}/api/v1/jobs/bad`, { headers: { 'X-Client-ID': 'client' } });
  expect(invalid.status).toBe(400);
});

test('concurrent publishers claim distinct rows, recover expired leases and retry stable event IDs', async () => {
  // Isolate the publisher's due set from submissions made by preceding tests.
  await database.query("UPDATE outbox_events SET next_attempt_at=CURRENT_TIMESTAMP+interval '1 day'");
  const first = await submit(randomUUID());
  const second = await submit(randomUUID());
  const deliveries = [];
  const publisher = createPublisher({ database, publish: async (...args) => { deliveries.push(args); } });
  await Promise.all([publisher.tick(), publisher.tick()]);
  expect(deliveries).toHaveLength(2);
  expect(new Set(deliveries.map((d) => d[1].jobId))).toEqual(new Set([first.body.data.jobId, second.body.data.jobId]));
  const event = (await database.query('SELECT * FROM outbox_events WHERE job_id=$1', [first.body.data.jobId])).rows[0];
  // Simulate Redis accepting the job followed by loss of the PG acknowledgement.
  await database.query("UPDATE outbox_events SET status='publishing',published_at=NULL,locked_by='crashed',locked_until=created_at+interval '1 microsecond' WHERE id=$1", [event.id]);
  await publisher.tick();
  expect(deliveries[2][2].jobId).toBe(`event-${event.id}`);
  expect((await database.query('SELECT status,attempt_count FROM outbox_events WHERE id=$1', [event.id])).rows[0]).toEqual({ status: 'published', attempt_count: 2 });
});

test('Redis failure retains publishing intent and a stale publisher cannot acknowledge a newer lease', async () => {
  const submitted = await submit(randomUUID());
  const event = (await database.query('SELECT * FROM outbox_events WHERE job_id=$1', [submitted.body.data.jobId])).rows[0];
  const failing = createPublisher({ database, publish: async () => { throw new Error('secret Redis credentials'); } });
  await failing.tick();
  const failed = (await database.query('SELECT * FROM outbox_events WHERE id=$1', [event.id])).rows[0];
  expect(failed.status).toBe('failed'); expect(failed.last_error).not.toContain('secret');
  await database.query('UPDATE outbox_events SET next_attempt_at=CURRENT_TIMESTAMP WHERE id=$1', [event.id]);
  const stale = createPublisher({ database, publish: async () => {
    await database.query("UPDATE outbox_events SET locked_by='new-owner' WHERE id=$1", [event.id]);
  } });
  await stale.tick();
  expect((await database.query('SELECT status,locked_by FROM outbox_events WHERE id=$1', [event.id])).rows[0]).toEqual({ status: 'publishing', locked_by: 'new-owner' });
});

test('backpressure rejects new submissions atomically while preserving duplicate responses', async () => {
  const scoped = createJobService(database, { MAX_PENDING_JOBS_PER_TYPE: '1' });
  const input = { type: 'report', payload: { rows: [] }, priority: 5, scheduledAt: null };
  const key = randomUUID();
  const first = await scoped.submit('pressure', key, input);
  expect(first.created).toBe(true);
  expect((await scoped.submit('pressure', key, input)).created).toBe(false);
  await expect(scoped.submit('pressure', randomUUID(), input)).rejects.toMatchObject({ status: 503, code: 'BACKPRESSURE' });
  expect((await database.query("SELECT count(*)::int AS count FROM jobs WHERE client_id='pressure'")).rows[0].count).toBe(1);
});

test('HTTP scheduling and DLQ contracts validate scope and input', async () => {
  const created = await submit(randomUUID());
  const id = created.body.data.jobId;
  const headers = { 'Content-Type': 'application/json', 'X-Client-ID': 'client' };
  expect((await fetch(`${base}/api/v1/jobs/${id}/schedule`, { method: 'PATCH', headers, body: JSON.stringify({ scheduledAt: new Date(Date.now() + 60000).toISOString() }) })).status).toBe(200);
  expect((await fetch(`${base}/api/v1/jobs/${id}/cancel`, { method: 'POST', headers })).status).toBe(200);
  const list = await fetch(`${base}/api/v1/dlq`, { headers });
  expect(list.status).toBe(200); expect((await list.json()).data.entries).toEqual([]);
  expect((await fetch(`${base}/api/v1/dlq?cursor=bad`, { headers })).status).toBe(400);
  const missing = randomUUID();
  expect((await fetch(`${base}/api/v1/dlq/${missing}`, { headers })).status).toBe(404);
  expect((await fetch(`${base}/api/v1/dlq/${missing}/discard`, { method: 'POST', headers, body: '{}' })).status).toBe(404);
  expect((await fetch(`${base}/api/v1/dlq/${missing}/replay`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'test' }, body: '{}' })).status).toBe(404);
});

test('a stalled queue removal times out and preserves cancellation publication for retry', async () => {
  await database.query("UPDATE outbox_events SET next_attempt_at=CURRENT_TIMESTAMP+interval '1 day',locked_until=CASE WHEN locked_by IS NOT NULL THEN CURRENT_TIMESTAMP+interval '1 day' ELSE NULL END");
  const created = await submit(randomUUID());
  await database.query("UPDATE outbox_events SET next_attempt_at=CURRENT_TIMESTAMP+interval '1 day' WHERE job_id=$1", [created.body.data.jobId]);
  await createManagement(database).cancel('client', created.body.data.jobId);
  const publisher = createPublisher({ database, env: { OUTBOX_PUBLISH_TIMEOUT_MS: '20' }, remove: () => new Promise(() => {}) });
  let timer;
  try {
    const result = await Promise.race([publisher.tick().then(() => 'finished'), new Promise((resolve) => { timer = setTimeout(() => resolve('hung'), 500); })]);
    expect(result).toBe('finished');
  } finally { clearTimeout(timer); }
  expect((await database.query("SELECT status,last_error FROM outbox_events WHERE job_id=$1 AND event_type='job.cancel'", [created.body.data.jobId])).rows[0])
    .toEqual({ status: 'failed', last_error: 'Publication failed; retry scheduled' });
  expect((await database.query('SELECT status FROM jobs WHERE id=$1', [created.body.data.jobId])).rows[0].status).toBe('cancelled');
  await database.query("UPDATE outbox_events SET next_attempt_at=CURRENT_TIMESTAMP WHERE job_id=$1 AND event_type='job.cancel'", [created.body.data.jobId]);
  await createPublisher({ database, remove: async () => {} }).tick();
  expect((await database.query("SELECT status FROM outbox_events WHERE job_id=$1 AND event_type='job.cancel'", [created.body.data.jobId])).rows[0].status).toBe('published');
});
