import { closePool } from '../database/pool.js';
import { closeRedis } from '../queue/redis.js';
import { closeQueues } from '../queue/queues.js';

export async function closeInfrastructure({ postgres = closePool, redis = closeRedis, queues = closeQueues } = {}) {
  // Queues must release their shared connection before Redis is disconnected.
  const queueResult = await Promise.allSettled([Promise.resolve().then(queues)]);
  const results = await Promise.allSettled([
    Promise.resolve().then(postgres),
    Promise.resolve().then(redis),
  ]);
  const failed = ['PostgreSQL', 'Redis'].filter((_, index) => results[index].status === 'rejected');
  if (queueResult[0].status === 'rejected') failed.push('Queues');
  if (failed.length) throw new Error(`Infrastructure cleanup failed: ${failed.join(', ')}`);
}
