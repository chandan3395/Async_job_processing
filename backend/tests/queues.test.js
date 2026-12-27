import { expect, test, jest } from '@jest/globals';
import { createQueueManager, queueDefaults, jobTypes } from '../src/queue/queues.js';

function fixture() {
  const clients = [];
  const connection = jest.fn(() => 'shared');
  const makeQueue = jest.fn((name, options) => {
    const q = { name, options, on: jest.fn(), add: jest.fn().mockResolvedValue({ id: 'event-1' }), getJobCounts: jest.fn().mockResolvedValue({ waiting: 0 }), close: jest.fn().mockResolvedValue() };
    clients.push(q); return q;
  });
  return { manager: createQueueManager({ connection, makeQueue, env: { REDIS_HEALTH_TIMEOUT_MS: '20' } }), clients, makeQueue };
}
test('three lazy queues share the supplied connection and retain caller options', async () => {
  const f = fixture();
  for (const type of jobTypes) {
    expect(f.manager.get(type)).toBe(f.manager.get(type));
    await f.manager.add(type, { jobId: 'logical' }, { jobId: 'event-1', attempts: 7, delay: 500 });
  }
  expect(f.makeQueue).toHaveBeenCalledTimes(3);
  for (const q of f.clients) {
    expect(q.options.connection).toBe('shared');
    expect(q.add).toHaveBeenCalledWith(q.name, { jobId: 'logical' }, { jobId: 'event-1', attempts: 7, delay: 500 });
  }
  await f.manager.close();
});
test('malformed types, IDs and scheduling options are rejected before Redis use', async () => {
  const f = fixture();
  await expect(f.manager.add('sms', {}, { jobId: 'event-1' })).rejects.toThrow();
  for (const jobId of [undefined, '123', 'event:1', '']) await expect(f.manager.add('email', {}, { jobId })).rejects.toThrow();
  await expect(f.manager.add('email', [], { jobId: 'event-1' })).rejects.toThrow();
  await expect(f.manager.add('email', {}, { jobId: 'event-1', delay: -1 })).rejects.toThrow();
  expect(f.makeQueue).not.toHaveBeenCalled();
  expect(() => queueDefaults({ JOB_MAX_ATTEMPTS: '0' })).toThrow();
});
test('health reports per-queue failures and bounded timeouts', async () => {
  const f = fixture();
  f.manager.get('report').getJobCounts.mockRejectedValue(new Error('offline'));
  f.manager.get('webhook').getJobCounts.mockImplementation(() => new Promise(() => {}));
  expect(await f.manager.health()).toEqual({ email: { healthy: true, counts: { waiting: 0 } }, report: { healthy: false }, webhook: { healthy: false } });
  await f.manager.close();
});
test('cleanup attempts every queue even if one fails and does not close shared Redis', async () => {
  const f = fixture();
  jobTypes.forEach(f.manager.get);
  f.clients[0].close.mockRejectedValue(new Error('close failed'));
  await expect(f.manager.close()).rejects.toThrow('Queue cleanup failed');
  f.clients.forEach((q) => expect(q.close).toHaveBeenCalledTimes(1));
});
