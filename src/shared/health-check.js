import { checkDatabase } from '../database/health.js';
import { checkRedis } from '../queue/redis-health.js';
import { queues } from '../queue/queues.js';
import { getRedis, withDeadline } from '../queue/redis.js';
import { closeInfrastructure } from './shutdown.js';

try {
  const [postgres, redis, queueHealth] = await Promise.all([
    checkDatabase().then(() => ({ healthy: true })).catch(() => ({ healthy: false })),
    checkRedis().then(() => ({ healthy: true })).catch(() => ({ healthy: false })),
    queues.health(),
  ]);
  const workers = { email: 0, report: 0, webhook: 0 };
  if (redis.healthy) {
    await withDeadline(async () => {
      let cursor = '0';
      do {
        const [next, keys] = await getRedis().scan(cursor, 'MATCH', `${process.env.QUEUE_PREFIX || 'bull'}:app:heartbeat:*`, 'COUNT', 100);
        cursor = next;
        for (const key of keys) {
          const raw = await getRedis().get(key);
          if (raw) { const value = JSON.parse(raw); if (Object.hasOwn(workers, value.type)) workers[value.type]++; }
        }
      } while (cursor !== '0');
    }, 3000).catch(() => {});
  }
  console.log(JSON.stringify({ postgres, redis, queues: queueHealth, workerHeartbeats: workers }, null, 2));
  if (!postgres.healthy || !redis.healthy || Object.values(queueHealth).some((q) => !q.healthy)) process.exitCode = 1;
} finally { await closeInfrastructure(); }
