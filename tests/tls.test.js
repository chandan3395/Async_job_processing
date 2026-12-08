import { expect, test } from '@jest/globals';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { databaseConfig } from '../src/database/config.js';
import { redisConfig } from '../src/queue/redis-config.js';
import { tlsOptions } from '../src/shared/tls.js';

test('PostgreSQL and Redis enable verified TLS and leave local plaintext defaults intact', () => {
  const pg = { POSTGRES_DB: 'test', POSTGRES_USER: 'test', POSTGRES_PASSWORD: 'test' };
  expect(databaseConfig(pg).ssl).toBe(false);
  expect(redisConfig('producer', {})).not.toHaveProperty('tls');
  expect(databaseConfig({ ...pg, POSTGRES_TLS: 'true' }).ssl).toEqual({ rejectUnauthorized: true, minVersion: 'TLSv1.2' });
  expect(redisConfig('worker', { REDIS_TLS: 'true' }).tls).toEqual({ rejectUnauthorized: true, minVersion: 'TLSv1.2' });
});

test('custom CA configuration is loaded without disabling verification', () => {
  const directory = mkdtempSync(join(tmpdir(), 'job-ca-'));
  const path = join(directory, 'test-ca.pem');
  try {
    writeFileSync(path, 'test CA configuration fixture');
    expect(tlsOptions('POSTGRES', { POSTGRES_TLS: 'true', POSTGRES_TLS_CA_FILE: path }))
      .toMatchObject({ rejectUnauthorized: true, ca: 'test CA configuration fixture' });
    expect(() => tlsOptions('REDIS', { REDIS_TLS_CA_FILE: path })).toThrow('requires TLS');
    writeFileSync(path, '');
    expect(() => tlsOptions('REDIS', { REDIS_TLS: 'true', REDIS_TLS_CA_FILE: path })).toThrow(/^REDIS_TLS_CA_FILE could not be read$/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('invalid TLS flags and unreadable CA paths fail without echoing sensitive paths', () => {
  expect(() => tlsOptions('POSTGRES', { POSTGRES_TLS: 'insecure' })).toThrow('must be true or false');
  expect(() => tlsOptions('REDIS', { REDIS_TLS: 'true', REDIS_TLS_CA_FILE: 'missing-private-path/ca.pem' })).toThrow(/^REDIS_TLS_CA_FILE could not be read$/);
});
