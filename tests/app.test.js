import { afterAll, beforeAll, expect, test } from '@jest/globals';
import app, { createApp } from '../src/api/app.js';

let server;
let baseUrl;

beforeAll(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test('health check responds without database or queue services', async () => {
  const response = await fetch(`${baseUrl}/health`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toMatch(/application\/json/);
  expect(await response.json()).toEqual({ status: 'ok' });
});

test('unimplemented routes return 404', async () => {
  const response = await fetch(`${baseUrl}/jobs`, { method: 'POST' });
  expect(response.status).toBe(404);
});

test('database failure changes readiness and submission without changing liveness', async () => {
  const failure = Object.assign(new Error('Connection unavailable'), { code: 'ECONNREFUSED' });
  const isolated = createApp({ databaseHealth: async () => { throw failure; }, jobs: { submit: async () => { throw failure; } } });
  let listener;
  await new Promise((resolve) => { listener = isolated.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${listener.address().port}`;
  try {
    expect((await fetch(`${url}/health/live`)).status).toBe(200);
    expect((await fetch(`${url}/health/ready`)).status).toBe(503);
    const response = await fetch(`${url}/api/v1/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-ID': 'test', 'Idempotency-Key': 'key' }, body: JSON.stringify({ type: 'email', payload: { to: 'test@example.test', subject: 'test', text: 'test' } }) });
    expect(response.status).toBe(503);
  } finally { await new Promise((resolve) => listener.close(resolve)); }
});
