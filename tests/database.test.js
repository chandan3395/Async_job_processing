import { expect, test } from '@jest/globals';
import { databaseConfig } from '../src/database/config.js';
import { databaseErrorCode } from '../src/database/errors.js';
import { checkDatabase } from '../src/database/health.js';
import { closePool } from '../src/database/pool.js';

const environment = { POSTGRES_DB: 'test', POSTGRES_USER: 'test', POSTGRES_PASSWORD: 'secret' };

test('database configuration uses explicit environment settings and pool limits', () => {
  expect(databaseConfig({ ...environment, POSTGRES_PORT: '5433', POSTGRES_POOL_MAX: '4' }))
    .toMatchObject({ host: 'localhost', port: 5433, max: 4, connectionTimeoutMillis: 5000 });
});

test('invalid configuration fails without including credentials', () => {
  expect(() => databaseConfig({ ...environment, POSTGRES_PORT: 'secret' })).toThrow('POSTGRES_PORT must');
  expect(() => databaseConfig({ ...environment, POSTGRES_PASSWORD: '' })).toThrow('POSTGRES_PASSWORD is required');
  expect(() => databaseConfig({ ...environment, POSTGRES_POOL_MAX: '0' })).toThrow('POSTGRES_POOL_MAX must');
});

test('diagnostics omit error messages and reject invalid error codes', () => {
  expect(databaseErrorCode({ code: '28P01', message: 'secret' })).toBe('28P01');
  expect(databaseErrorCode({ code: 'postgres://secret', message: 'secret' })).toBe('UNKNOWN');
});

test('health errors propagate so callers cannot mistake failure for readiness', async () => {
  await expect(checkDatabase({ query: async () => { throw new Error('offline'); } })).rejects.toThrow('offline');
  await expect(checkDatabase({ query: async () => ({ rows: [] }) })).rejects.toThrow('Unexpected database health response');
});

test('closing an unused pool does not require database configuration', async () => {
  await expect(closePool()).resolves.toBeUndefined();
});
