import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { cpus, platform } from 'node:os';
import pg from 'pg';
import { Worker } from 'bullmq';
import { getPool, closePool } from '../src/database/pool.js';
import { databaseConfig } from '../src/database/config.js';
import { runMigrations } from '../src/database/migrate.js';
import { createApp } from '../src/api/app.js';
import { createJobService } from '../src/modules/jobs/service.js';
import { createPublisher } from '../src/publisher/publisher.js';
import { createQueueManager } from '../src/queue/queues.js';
import { createRedisConnection, closeRedis } from '../src/queue/redis.js';
import { createExecution } from '../src/workers/execution.js';
import { createProcessor } from '../src/workers/runtime.js';

const name = `benchmark_${randomUUID().replaceAll('-', '')}`;
let database, created = false;
const results = [];
try {
  await getPool().query(`CREATE DATABASE "${name}"`); created = true;
  database = new pg.Pool({ ...databaseConfig(), database: name }); await runMigrations({ database });
  for (const concurrency of [1, 5]) {
    const env = { ...process.env, QUEUE_PREFIX: `bench-${randomUUID()}` };
    const queues = createQueueManager({ env });
    const execution = createExecution({ database });
    const adapter = { provider: 'benchmark-simulation', timeoutMs: 1000, execute: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5)); return { reference: 'simulated' };
    } };
    const worker = new Worker('email', createProcessor({ type: 'email', execution, adapter }), { connection: createRedisConnection('worker'), prefix: env.QUEUE_PREFIX, concurrency });
    worker.on('error', () => {});
    const publisher = createPublisher({ database, publish: (...args) => queues.add(...args) });
    const app = createApp({ jobs: createJobService(database) });
    let server;
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    let stop = false;
    const publishing = (async () => { while (!stop) { if (!await publisher.tick()) await new Promise((resolve) => setTimeout(resolve, 5)); } })();
    try {
      const count = 100; const clientId = `bench-${concurrency}`; const latencies = [];
      let next = 0;
      const started = performance.now();
      await Promise.all(Array.from({ length: 10 }, async () => {
        while (next++ < count) {
          const begin = performance.now();
          const response = await fetch(`${base}/api/v1/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-ID': clientId, 'Idempotency-Key': randomUUID() }, body: JSON.stringify({ type: 'email', payload: { to: 'benchmark@example.test', subject: 'benchmark', text: 'simulated work' } }) });
          if (response.status !== 202) throw new Error(`Submission failed: ${response.status}`);
          await response.json(); latencies.push(performance.now() - begin);
        }
      }));
      const acceptanceMs = performance.now() - started;
      const deadline = Date.now() + 60000;
      let completed = 0;
      while (completed < count && Date.now() < deadline) {
        completed = (await database.query("SELECT count(*)::int AS n FROM jobs WHERE client_id=$1 AND status='completed'", [clientId])).rows[0].n;
        if (completed < count) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (completed !== count) throw new Error('Benchmark completion deadline exceeded');
      const totalMs = performance.now() - started;
      latencies.sort((a, b) => a - b);
      results.push({ jobs: count, submissionConcurrency: 10, workerConcurrency: concurrency, acceptanceMs: Math.round(acceptanceMs), acceptanceP95Ms: Math.round(latencies[Math.ceil(count * 0.95) - 1]), endToEndMs: Math.round(totalMs), completedPerSecond: Number((count * 1000 / totalMs).toFixed(2)) });
    } finally {
      stop = true; await publishing;
      await new Promise((resolve) => server.close(resolve));
      await worker.close(); await queues.get('email').obliterate({ force: true }); await queues.close();
    }
  }
  const report = { measuredAt: new Date().toISOString(), node: process.version, platform: platform(), logicalCpus: cpus().length, workload: '100 email jobs per run; local HTTP API, Docker PostgreSQL/Redis, simulated 5ms provider; no actual delivery; single publisher; includes submission and durable writes; not production capacity', results };
  await mkdir(new URL('../../docs/', import.meta.url), { recursive: true }); await writeFile(new URL('../../docs/BENCHMARK_RESULTS.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await closeRedis();
  if (database) await database.end();
  if (created) await getPool().query(`DROP DATABASE "${name}"`);
  await closePool();
}
