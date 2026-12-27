import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'vite';

test('DLQ requests use scoped endpoints and replay idempotency headers', async () => {
  process.env.VITE_API_BASE_URL = '/backend';
  const server = await createServer({
    configFile: false, server: { middlewareMode: true, hmr: { server: createHttpServer() }, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] }, appType: 'custom',
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, options) => {
      calls.push({ url, ...options });
      return new Response(JSON.stringify({ success: true, data: { confirmed: true } }), { status: 200 });
    };
    const api = await server.ssrLoadModule('/src/api/dlq.ts');
    const signal = new AbortController().signal;
    assert.deepEqual(await api.listDlq('scope', 'open', 'email', 'cursor', signal), { confirmed: true });
    await api.inspectDlq('scope', 'record', signal);
    await api.replayDlq('scope', 'record', 'stable-key');
    await api.discardDlq('scope', 'record');
    assert.equal(calls[0].url, '/backend/api/v1/dlq?limit=20&status=open&jobType=email&cursor=cursor');
    assert.equal(calls[1].url, '/backend/api/v1/dlq/record');
    assert.equal(calls[2].url, '/backend/api/v1/dlq/record/replay');
    assert.equal(calls[3].url, '/backend/api/v1/dlq/record/discard');
    for (const call of calls) assert.equal(call.headers.get('X-Client-ID'), 'scope');
    assert.equal(calls[2].method, 'POST');
    assert.equal(calls[2].headers.get('Idempotency-Key'), 'stable-key');
    assert.equal(calls[3].method, 'POST');
  } finally {
    globalThis.fetch = originalFetch;
    await server.close();
    delete process.env.VITE_API_BASE_URL;
  }
});
