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

async function withAppServer(options, run) {
  const isolated = createApp(options);
  let listener;
  await new Promise((resolve) => { listener = isolated.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${listener.address().port}`;
  try { await run(url); }
  finally { await new Promise((resolve) => listener.close(resolve)); }
}

test('configured exact frontend origin receives CORS permission', async () => {
  const allowedOrigin = 'https://frontend.example.onrender.com';
  await withAppServer({ env: { CORS_ALLOWED_ORIGINS: ` ${allowedOrigin} , https://another.example ` } }, async (url) => {
    const response = await fetch(`${url}/health`, { headers: { Origin: allowedOrigin } });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(allowedOrigin);
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();

    const noOriginResponse = await fetch(`${url}/health`);
    expect(noOriginResponse.status).toBe(200);
    expect(noOriginResponse.headers.get('access-control-allow-origin')).toBeNull();
  });
});

test('unapproved origin receives no CORS permission', async () => {
  await withAppServer({ env: { CORS_ALLOWED_ORIGINS: 'https://frontend.example.onrender.com' } }, async (url) => {
    const response = await fetch(`${url}/health`, { headers: { Origin: 'https://unapproved.example' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
  });
});

test('allowed CORS preflight advertises the configured methods and request headers', async () => {
  const allowedOrigin = 'https://frontend.example.onrender.com';
  await withAppServer({ env: { CORS_ALLOWED_ORIGINS: allowedOrigin } }, async (url) => {
    const response = await fetch(`${url}/api/v1/jobs`, {
      method: 'OPTIONS',
      headers: {
        Origin: allowedOrigin,
        'Access-Control-Request-Method': 'PATCH',
        'Access-Control-Request-Headers': 'Accept, Content-Type, X-Client-ID, Idempotency-Key',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(allowedOrigin);
    expect(response.headers.get('access-control-allow-methods')).toBe('GET,POST,PATCH,OPTIONS');
    expect(response.headers.get('access-control-allow-headers')).toBe('Accept,Content-Type,X-Client-ID,Idempotency-Key');
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
  });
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
