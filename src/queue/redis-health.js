import { redisManager, withDeadline } from './redis.js';
import { redisHealthTimeout } from './redis-config.js';

export async function checkRedis({ manager = redisManager, timeoutMs = redisHealthTimeout() } = {}) {
  // Isolated probe: a timed-out PING must not interrupt a worker connection.
  const client = manager.createConnection('producer');
  try {
    await withDeadline(async () => {
      await client.connect();
      const reply = await client.ping();
      if (reply !== 'PONG') throw new Error('Unexpected Redis health response');
    }, timeoutMs);
    return { status: 'ok' };
  } catch {
    throw new Error('Redis connectivity check failed');
  } finally {
    await manager.release(client, { force: true });
  }
}
