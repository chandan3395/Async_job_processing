import { afterAll, beforeAll, expect, test } from '@jest/globals';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdapter, postJson, publicAddress } from '../src/modules/providers.js';
import { fingerprint, validateSubmission } from '../src/modules/jobs/validation.js';

let server, origin, directory;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'jobs-provider-'));
  server = createServer((req, res) => {
    req.resume();
    if (req.url === '/rate') { res.writeHead(429, { 'Retry-After': '2' }); res.end(); }
    else if (req.url === '/redirect') { res.writeHead(302, { Location: '/success' }); res.end(); }
    else if (req.url === '/wait') { req.on('close', () => res.destroy()); }
    else { res.writeHead(202); res.end('accepted'); }
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
test('local email and CSV adapters produce deterministic artifacts and escape spreadsheet formulas', async () => {
  const env = { ARTIFACT_DIRECTORY: directory };
  const context = { key: 'run-test', signal: new AbortController().signal };
  const email = createAdapter('email', env);
  await email.execute({ to: 'a@example.test', subject: 'Test', text: 'Test' }, context);
  await email.execute({ to: 'a@example.test', subject: 'Test', text: 'Test' }, context);
  expect(JSON.parse(await readFile(join(directory, 'run-test.email.json'), 'utf8')).simulated).toBe(true);
  await createAdapter('report', env).execute({ rows: [{ name: '=BAD()', amount: 2 }] }, context);
  expect(await readFile(join(directory, 'run-test.csv'), 'utf8')).toContain("'=BAD()");
  expect((await readdir(directory)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
});
test('HTTP adapters enforce origin/address rules, do not follow redirects, honor Retry-After and abort', async () => {
  const env = { NODE_ENV: 'test', ALLOW_PRIVATE_PROVIDER_URLS: 'true', WEBHOOK_ALLOWED_ORIGINS: origin };
  const options = { env, webhook: true, key: 'run-test', signal: new AbortController().signal };
  expect((await postJson(`${origin}/success`, {}, options)).metadata.httpStatus).toBe(202);
  await expect(postJson(`${origin}/rate`, {}, options)).rejects.toMatchObject({ permanent: false, retryAfterMs: 2000, code: 'HTTP_429' });
  await expect(postJson(`${origin}/redirect`, {}, options)).rejects.toMatchObject({ permanent: true });
  await expect(postJson(`${origin}/success`, {}, { ...options, env: { ...env, WEBHOOK_ALLOWED_ORIGINS: '' } })).rejects.toMatchObject({ permanent: true });
  await expect(postJson(`${origin}/success`, {}, { ...options, env: { ...env, NODE_ENV: 'production' } })).rejects.toMatchObject({ permanent: true });
  await expect(postJson(`${origin}/wait`, {}, { ...options, signal: AbortSignal.timeout(50) })).rejects.toThrow();
});
test('private and special-use IP addresses are rejected', () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2001:db8::1']) expect(publicAddress(address)).toBe(false);
  expect(publicAddress('8.8.8.8')).toBe(true);
});
test('canonical fingerprints ignore object key order but preserve array order and meaningful differences', () => {
  expect(fingerprint({ b: 2, a: { c: 3 } })).toBe(fingerprint({ a: { c: 3 }, b: 2 }));
  expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  expect(() => validateSubmission({ type: 'report', payload: { rows: [{ nested: {} }] } })).toThrow();
  expect(() => validateSubmission({ type: 'webhook', payload: { url: 'file:///etc/passwd', body: {} } })).toThrow();
});
