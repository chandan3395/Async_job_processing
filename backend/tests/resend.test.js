import { afterAll, beforeAll, expect, jest, test } from '@jest/globals';
import { createServer } from 'node:http';
import { sendResend } from '../src/modules/email/processor.js';
import { createAdapter, postJson } from '../src/modules/providers.js';
import { createProcessor } from '../src/workers/runtime.js';

let server, origin, received, reply;
const env = { EMAIL_MODE: 'resend', RESEND_API_KEY: 'test-key', EMAIL_FROM: 'sender@example.test', NODE_ENV: 'test', ALLOW_PRIVATE_PROVIDER_URLS: 'true', EMAIL_HTTP_TOKEN: 'other-token' };
const payload = { to: 'recipient@example.test', subject: 'Hello', text: 'Message' };
const context = { key: 'run-original', signal: new AbortController().signal, env };
const send = (url, body, options) => {
  expect(url).toBe('https://api.resend.com/emails');
  return postJson(origin, body, options);
};

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = { headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) };
    res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
    res.end(JSON.stringify(reply.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

test('sends the durable key and mapped body, and returns the actual provider ID', async () => {
  reply = { status: 200, body: { id: 'email-123' } };
  const result = await sendResend(payload, { ...context, send });
  expect(received.headers.authorization).toBe('Bearer test-key');
  expect(received.headers['idempotency-key']).toBe('run-original');
  expect(received.body).toEqual({ from: env.EMAIL_FROM, ...payload });
  expect(result.reference).toBe('email-123');
  const finish = jest.fn().mockResolvedValue({ stale: false });
  const processor = createProcessor({ type: 'email', execution: {
    leaseMs: 30000, claim: async () => ({ action: 'execute', job: { payload }, operation: { provider_idempotency_key: context.key } }), finish,
  }, adapter: { timeoutMs: 1000, execute: (data, options) => sendResend(data, { ...options, env, send }) } });
  await processor({ id: 'queue-id', data: { jobId: '11111111-1111-4111-8111-111111111111' } });
  expect(finish).toHaveBeenCalledWith(expect.any(Object), expect.objectContaining({ result: expect.objectContaining({ reference: 'email-123' }) }));
});

test.each([
  ['concurrent_idempotent_requests', false], ['invalid_idempotent_request', true],
])('%s is classified correctly', async (name, permanent) => {
  reply = { status: 409, body: { name }, headers: { 'Retry-After': '2' } };
  await expect(sendResend(payload, { ...context, send })).rejects.toMatchObject({ code: name, permanent, retryAfterMs: 2000 });
});

test.each(['RESEND_API_KEY', 'EMAIL_FROM'])('requires %s', async (missing) => {
  await expect(sendResend(payload, { ...context, env: { ...env, [missing]: '' }, send })).rejects.toMatchObject({ permanent: true, code: 'PROVIDER_NOT_CONFIGURED' });
});

test('handles invalid responses and ordinary HTTP errors', async () => {
  reply = { status: 200, body: {} };
  await expect(sendResend(payload, { ...context, send })).rejects.toMatchObject({ permanent: false, code: 'INVALID_PROVIDER_RESPONSE' });
  reply = { status: 503, body: {} };
  await expect(sendResend(payload, { ...context, send })).rejects.toMatchObject({ permanent: false, code: 'HTTP_503' });
  reply = { status: 401, body: {} };
  await expect(sendResend(payload, { ...context, send })).rejects.toMatchObject({ permanent: true, code: 'HTTP_401' });
  expect(createAdapter('email', env).provider).toBe('email-resend');
});

test('generic HTTP email remains functional', async () => {
  reply = { status: 202, body: {} };
  const adapter = createAdapter('email', { ...env, EMAIL_MODE: 'http', EMAIL_HTTP_URL: origin });
  expect((await adapter.execute(payload, context)).reference).toBe(context.key);
  expect(received.body).toEqual(payload);
  expect(received.headers.authorization).toBe('Bearer other-token');
});
