import { checkRedis } from './redis-health.js';
import { closeRedis } from './redis.js';

try {
  await checkRedis();
  console.log('Redis connectivity check passed (PING/PONG).');
} catch {
  console.error('Redis connectivity check failed. Check configuration and availability.');
  process.exitCode = 1;
} finally {
  await closeRedis();
}
