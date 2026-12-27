import { expect, jest, test } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { redisConfig, redisHealthTimeout } from '../src/queue/redis-config.js';
import { createRedisManager } from '../src/queue/redis.js';
import { checkRedis } from '../src/queue/redis-health.js';
import { closeInfrastructure } from '../src/shared/shutdown.js';

function setup() {
  const clients = [];
  const logger = { error: jest.fn(), warn: jest.fn() };
  const manager = createRedisManager({ env: { REDIS_SHUTDOWN_TIMEOUT_MS: '15' }, logger,
    createClient: (options) => {
      const client = new EventEmitter();
      client.options = options;
      client.status = 'wait';
      client.connect = jest.fn(async () => { client.status = 'ready'; });
      client.ping = jest.fn(async () => 'PONG');
      client.quit = jest.fn(async () => 'OK');
      client.disconnect = jest.fn(() => { client.status = 'end'; });
      clients.push(client);
      return client;
    },
  });
  return { manager, clients, logger };
}

test('producer and worker configurations support BullMQ without blocking command timeouts', () => {
  const producer = redisConfig('producer', {});
  const worker = redisConfig('worker', {});
  expect(producer).toMatchObject({ port: 6379, db: 0, lazyConnect: true, maxRetriesPerRequest: 1 });
  expect(worker.maxRetriesPerRequest).toBeNull();
  for (const options of [producer, worker]) {
    expect(options).not.toHaveProperty('commandTimeout');
    expect(options).not.toHaveProperty('socketTimeout');
    expect(options).not.toHaveProperty('keyPrefix');
    expect(options.retryStrategy(1)).toBe(100);
    expect(options.retryStrategy(10000)).toBe(2000);
  }
});

test('environment overrides include credentials, TLS, database and producer retry limits', () => {
  expect(redisConfig('producer', { REDIS_HOST: 'redis', REDIS_PORT: '6380', REDIS_DB: '2',
    REDIS_USERNAME: 'user', REDIS_PASSWORD: 'secret', REDIS_TLS: 'true', REDIS_PRODUCER_MAX_RETRIES: '0', REDIS_CONNECT_TIMEOUT_MS: '1200' }))
    .toMatchObject({ host: 'redis', port: 6380, db: 2, username: 'user', password: 'secret', tls: {}, maxRetriesPerRequest: 0, connectTimeout: 1200 });
});

test('invalid settings fail without exposing their values', () => {
  expect(() => redisConfig('producer', { REDIS_PORT: 'secret' })).toThrow('REDIS_PORT must');
  expect(() => redisConfig('worker', { REDIS_DB: '-1' })).toThrow('REDIS_DB must');
  expect(() => redisConfig('producer', { REDIS_TLS: 'yes' })).toThrow('REDIS_TLS must');
  expect(() => redisConfig('other', {})).toThrow('Unknown Redis connection role');
  expect(() => redisHealthTimeout({ REDIS_HEALTH_TIMEOUT_MS: '0' })).toThrow('REDIS_HEALTH_TIMEOUT_MS must');
});

test('connections are lazy, producers are shared, workers are dedicated and errors are sanitized', async () => {
  const { manager, logger } = setup();
  const producer = manager.getProducer();
  expect(manager.getProducer()).toBe(producer);
  expect(producer.connect).not.toHaveBeenCalled();
  expect(manager.createConnection('worker')).not.toBe(manager.createConnection('worker'));
  expect(() => producer.emit('error', new Error('secret connection URL'))).not.toThrow();
  expect(logger.error).toHaveBeenCalledWith('Redis producer connection error; reconnecting when possible.');
  await manager.close();
});

test('health performs connect and PING then releases the isolated probe', async () => {
  const { manager, clients } = setup();
  await expect(checkRedis({ manager })).resolves.toEqual({ status: 'ok' });
  expect(clients[0].connect).toHaveBeenCalledTimes(1);
  expect(clients[0].ping).toHaveBeenCalledTimes(1);
  expect(clients[0].disconnect).toHaveBeenCalled();
  expect(clients[0].quit).not.toHaveBeenCalled();
});

test.each(['connection', 'ping', 'wrong-response', 'timeout'])('health reports %s failure and releases the probe', async (kind) => {
  const { manager, clients } = setup();
  const create = manager.createConnection;
  manager.createConnection = (role) => {
    const client = create(role);
    if (kind === 'connection') client.connect.mockRejectedValue(new Error('secret'));
    if (kind === 'ping') client.ping.mockRejectedValue(new Error('secret'));
    if (kind === 'wrong-response') client.ping.mockResolvedValue('NOT PONG');
    if (kind === 'timeout') client.ping.mockImplementation(() => new Promise(() => {}));
    return client;
  };
  await expect(checkRedis({ manager, timeoutMs: 15 })).rejects.toThrow('Redis connectivity check failed');
  expect(clients[0].disconnect).toHaveBeenCalled();
  await manager.close();
});

test('cleanup quits ready clients, disconnects offline clients and is safe to repeat', async () => {
  const { manager } = setup();
  const producer = manager.getProducer();
  await producer.connect();
  const worker = manager.createConnection('worker');
  worker.status = 'reconnecting';
  const closing = manager.close();
  expect(manager.close()).toBe(closing);
  expect(() => manager.getProducer()).toThrow('closing');
  await closing;
  expect(producer.quit).toHaveBeenCalledTimes(1);
  expect(worker.quit).not.toHaveBeenCalled();
  expect(worker.disconnect).toHaveBeenCalled();
  await manager.close();
  expect(manager.getProducer()).not.toBe(producer);
  await manager.close();
});

test.each(['reject', 'timeout'])('cleanup forces disconnection when QUIT encounters %s', async (kind) => {
  const { manager, logger } = setup();
  const client = manager.getProducer();
  await client.connect();
  if (kind === 'reject') client.quit.mockRejectedValue(new Error('secret'));
  else client.quit.mockImplementation(() => new Promise(() => {}));
  await manager.close();
  expect(client.disconnect).toHaveBeenCalled();
  expect(logger.warn).toHaveBeenCalledWith('Redis graceful close failed or timed out; disconnecting.');
});

test('infrastructure shutdown attempts both services even when one fails', async () => {
  const postgres = jest.fn(async () => { throw new Error('secret'); });
  const redis = jest.fn(async () => {});
  await expect(closeInfrastructure({ postgres, redis })).rejects.toThrow('Infrastructure cleanup failed: PostgreSQL');
  expect(redis).toHaveBeenCalledTimes(1);
  await expect(closeInfrastructure({ postgres: async () => {}, redis: async () => {} })).resolves.toBeUndefined();
});
