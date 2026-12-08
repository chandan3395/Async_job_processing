import { afterAll, expect, test } from '@jest/globals';
import { getRedis, createRedisConnection, closeRedis, withDeadline } from '../src/queue/redis.js';
import { checkRedis } from '../src/queue/redis-health.js';

afterAll(async () => { await closeRedis(); });

test('actual PING health check succeeds independently of PostgreSQL', async () => {
  await expect(checkRedis()).resolves.toEqual({ status: 'ok' });
});

test('producer and worker clients connect and close without creating queue state', async () => {
  const producer = getRedis();
  const worker = createRedisConnection('worker');
  expect(getRedis()).toBe(producer);
  expect(worker.options.maxRetriesPerRequest).toBeNull();
  await expect(producer.ping()).resolves.toBe('PONG');
  await expect(worker.ping()).resolves.toBe('PONG');
  await closeRedis();
  // disconnect() is synchronous; ioredis emits the final end event asynchronously.
  await new Promise((resolve) => setImmediate(resolve));
  await expect(closeRedis()).resolves.toBeUndefined();
  await expect(getRedis().ping()).resolves.toBe('PONG');
});

test('a disconnected producer reconnects after losing its own server connection', async () => {
  const producer = getRedis();
  await producer.ping();
  const control = createRedisConnection('producer');
  const id = await producer.client('ID');
  let onReady;
  const ready = new Promise((resolve) => { onReady = resolve; producer.once('ready', onReady); });
  try {
    await withDeadline(async () => {
      await control.client('KILL', 'ID', id);
      await ready;
      await expect(producer.ping()).resolves.toBe('PONG');
    }, 5000);
  } finally {
    producer.removeListener('ready', onReady);
  }
});
