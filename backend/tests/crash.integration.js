import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import pg from 'pg';
import { Worker } from 'bullmq';
import { getPool, closePool } from '../src/database/pool.js';
import { databaseConfig } from '../src/database/config.js';
import { runMigrations } from '../src/database/migrate.js';
import { createJobService } from '../src/modules/jobs/service.js';
import { createQueueManager } from '../src/queue/queues.js';
import { createRedisConnection, closeRedis } from '../src/queue/redis.js';
import { createExecution } from '../src/workers/execution.js';
import { createProcessor } from '../src/workers/runtime.js';
import { createAdapter } from '../src/modules/providers.js';

const name = `crash_${randomUUID().replaceAll('-', '')}`;
const env = { ...process.env, POSTGRES_DB: name, QUEUE_PREFIX: `crash-${randomUUID()}`, OPERATION_LEASE_MS: '1000', WORKER_LOCK_MS: '1000', WORKER_STALLED_INTERVAL_MS: '1000', EMAIL_MODE: 'http', ALLOW_PRIVATE_PROVIDER_URLS: 'true', NODE_ENV: 'test', PROVIDER_TIMEOUT_MS: '10000' };
let database, queues, server, child, recovery, created, firstRequest;
const effects = new Set();
let requests = 0;
beforeAll(async () => {
  await getPool().query(`CREATE DATABASE "${name}"`); created = true;
  database = new pg.Pool({ ...databaseConfig(), database: name }); await runMigrations({ database });
  queues = createQueueManager({ env });
  server = createServer((req, res) => {
    requests++; effects.add(req.headers['idempotency-key']); req.resume();
    if (requests === 1) firstRequest(); // Provider accepts effect, worker has not persisted success.
    else { res.writeHead(202); res.end('accepted'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  env.EMAIL_HTTP_URL = `http://127.0.0.1:${server.address().port}/email`;
}, 15000);
afterAll(async () => {
  if (child && child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
  if (recovery) await recovery.close();
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  if (queues) { await queues.get('email').obliterate({ force: true }); await queues.close(); }
  await closeRedis();
  if (database) await database.end();
  if (created) await getPool().query(`DROP DATABASE "${name}"`);
  await closePool();
}, 15000);
test('a killed worker is recovered after lock/lease expiry and reuses provider idempotency identity', async () => {
  const jobs = createJobService(database);
  const job = (await jobs.submit('crash-test', randomUUID(), { type: 'email', payload: { to: 'test@example.test', subject: 'crash', text: 'test' }, priority: 5, scheduledAt: null })).job;
  const accepted = new Promise((resolve) => { firstRequest = resolve; });
  child = spawn(process.execPath, [fileURLToPath(new URL('../src/workers/email.js', import.meta.url))], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let diagnostics = '';
  child.stdout.on('data', (data) => { diagnostics += data; }); child.stderr.on('data', (data) => { diagnostics += data; });
  await queues.add('email', { jobId: job.jobId }, { jobId: `crash-${job.jobId}` });
  let timeout;
  try { await Promise.race([accepted, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(`Provider not reached: ${diagnostics}`)), 10000); })]); }
  finally { clearTimeout(timeout); }
  const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited;
  recovery = new Worker('email', createProcessor({ type: 'email', execution: createExecution({ database, env }), adapter: createAdapter('email', env) }), { connection: createRedisConnection('worker'), prefix: env.QUEUE_PREFIX, lockDuration: 1000, stalledInterval: 1000 });
  recovery.on('error', () => {});
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && (await jobs.get('crash-test', job.jobId)).status !== 'completed') await new Promise((resolve) => setTimeout(resolve, 100));
  expect((await jobs.get('crash-test', job.jobId)).status).toBe('completed');
  expect(requests).toBe(2); expect(effects.size).toBe(1);
  expect((await database.query('SELECT status,error_code FROM execution_attempts WHERE job_id=$1 ORDER BY attempt_number', [job.jobId])).rows).toEqual([{ status: 'failed', error_code: 'LEASE_EXPIRED' }, { status: 'succeeded', error_code: null }]);
}, 30000);
