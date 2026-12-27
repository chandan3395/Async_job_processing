import { Worker, DelayedError, UnrecoverableError } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { createExecution } from './execution.js';
import { createAdapter, ProcessingError } from '../modules/providers.js';
import { createRedisConnection } from '../queue/redis.js';
import { closeInfrastructure } from '../shared/shutdown.js';
import { integer } from '../shared/config.js';
import { uuid } from '../modules/jobs/validation.js';

export function createProcessor({ type, execution = createExecution(), adapter = createAdapter(type), workerId = randomUUID(), rateLimit = async () => {} }) {
  async function defer(job, token, until = Date.now() + 1000) {
    await job.moveToDelayed(Math.max(Date.now() + 100, until), token);
    throw new DelayedError();
  }
  return async (job, token) => {
    try { uuid(job.data.jobId); if (job.data.replayId) uuid(job.data.replayId); }
    catch { throw new UnrecoverableError('Invalid durable job reference'); }
    let context;
    try { context = await execution.claim({ ...job.data, queueName: type, bullmqJobId: job.id, workerId, provider: adapter.provider }); }
    catch { return defer(job, token); }
    if (context.action === 'skip') return { skipped: true };
    if (context.action === 'defer') return defer(job, token, context.until);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), adapter.timeoutMs);
    let renewing = false;
    let lost = false;
    let pendingRenewal = Promise.resolve();
    const heartbeat = setInterval(() => {
      if (renewing) return;
      renewing = true;
      pendingRenewal = execution.renew(context).then((owned) => {
        if (!owned) { lost = true; controller.abort(); }
      }).catch(() => { lost = true; controller.abort(); }).finally(() => { renewing = false; });
    }, Math.max(250, Math.floor(execution.leaseMs / 3)));
    let result, failure;
    try {
      result = await adapter.execute(context.job.payload, { key: context.operation.provider_idempotency_key, signal: controller.signal, attemptNumber: context.attempt?.attempt_number, replayId: context.replay?.id });
    } catch (error) {
      failure = error instanceof ProcessingError ? error : new ProcessingError('Provider operation failed or timed out', { code: 'PROVIDER_UNAVAILABLE' });
    } finally {
      clearTimeout(timeout); clearInterval(heartbeat); await pendingRenewal;
    }
    if (lost) return defer(job, token, Date.now() + execution.leaseMs);
    let outcome;
    try { outcome = await execution.finish(context, { result, failure }); }
    catch { return defer(job, token, Date.now() + execution.leaseMs); }
    if (outcome.stale) return defer(job, token);
    if (failure) {
      if (outcome.terminal) throw new UnrecoverableError(failure.message);
      // Use BullMQ's delivery backoff plus a queue-wide Retry-After gate.
      if (failure.retryAfterMs) await rateLimit(failure.retryAfterMs);
      throw failure;
    }
    return { processed: true };
  };
}

export function startWorker(type, { env = process.env, execution = createExecution({ env }), adapter = createAdapter(type, env) } = {}) {
  const key = type.toUpperCase();
  const workerId = randomUUID();
  const connection = createRedisConnection('worker');
  let worker;
  const processor = createProcessor({ type, execution, adapter, workerId, rateLimit: (ms) => worker.rateLimit(ms) });
  worker = new Worker(type, processor, {
    connection, prefix: env.QUEUE_PREFIX || 'bull',
    concurrency: integer(env, `${key}_CONCURRENCY`, type === 'report' ? 1 : 5, 1, 100),
    limiter: { max: integer(env, `${key}_RATE_LIMIT_MAX`, 10), duration: integer(env, `${key}_RATE_LIMIT_MS`, 1000) },
    lockDuration: integer(env, 'WORKER_LOCK_MS', 30000),
    stalledInterval: integer(env, 'WORKER_STALLED_INTERVAL_MS', 30000),
  });
  worker.on('error', () => console.error(`${type} worker infrastructure error; recovery will retry when possible.`));
  worker.on('completed', (job) => console.log(JSON.stringify({ event: 'job.completed', type, queueJobId: job.id })));
  worker.on('failed', (job) => console.warn(JSON.stringify({ event: 'job.attempt.failed', type, queueJobId: job?.id })));
  const heartbeatKey = `${env.QUEUE_PREFIX || 'bull'}:app:heartbeat:${type}:${workerId}`;
  let sending = false;
  const heartbeat = setInterval(async () => {
    if (sending || connection.status !== 'ready') return;
    sending = true;
    try { await connection.set(heartbeatKey, JSON.stringify({ type, workerId, at: new Date().toISOString() }), 'EX', 15); }
    catch { /* Redis connection logs are sanitized centrally. */ }
    finally { sending = false; }
  }, 5000);
  worker.once('closing', () => clearInterval(heartbeat));
  worker.once('closed', () => clearInterval(heartbeat));
  return worker;
}

export async function closeWorker(worker, infrastructure = closeInfrastructure) {
  // Always release process-owned resources even when BullMQ close rejects.
  const workerResult = await Promise.allSettled([Promise.resolve().then(() => worker.close())]);
  const infrastructureResult = await Promise.allSettled([Promise.resolve().then(infrastructure)]);
  if ([...workerResult, ...infrastructureResult].some((result) => result.status === 'rejected')) {
    throw new Error('Worker shutdown failed');
  }
}

export async function runWorker(type) {
  const worker = startWorker(type);
  console.log(`${type} worker started`);
  let stopping = false;
  async function stop() {
    if (stopping) return; stopping = true;
    const force = setTimeout(() => {
      console.error('Worker shutdown deadline reached; durable leases will expire.');
      process.exit(1);
    }, integer(process.env, 'WORKER_SHUTDOWN_MS', 30000));
    try { await closeWorker(worker); }
    finally { clearTimeout(force); }
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    stop().catch(() => {
      console.error('Worker shutdown failed after cleanup; terminating remaining handles.');
      process.exit(1);
    });
  });
}
