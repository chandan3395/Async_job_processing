import { afterAll, expect, test } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { createQueueManager } from '../src/queue/queues.js';
import { closeRedis } from '../src/queue/redis.js';

const manager = createQueueManager({ env: { ...process.env, QUEUE_PREFIX: `test-${randomUUID()}` } });
afterAll(async () => {
  try {
    for (const type of ['email', 'report', 'webhook']) await manager.get(type).obliterate({ force: true });
  } finally { await manager.close(); await closeRedis(); }
});
test('real queues deduplicate event IDs and retain delayed work and explicit options', async () => {
  for (const type of ['email', 'report', 'webhook']) {
    const options = { jobId: 'event-test', delay: 60000, attempts: 5 };
    const first = await manager.add(type, { jobId: randomUUID() }, options);
    await manager.add(type, { jobId: randomUUID() }, options);
    expect(await first.getState()).toBe('delayed');
    expect((await manager.get(type).getJob('event-test')).opts.attempts).toBe(5);
    expect(await manager.get(type).getJobCounts('delayed')).toMatchObject({ delayed: 1 });
  }
  expect(Object.values(await manager.health()).every((entry) => entry.healthy)).toBe(true);
}, 15000);
