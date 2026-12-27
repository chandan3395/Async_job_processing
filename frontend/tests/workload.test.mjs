import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';

process.env.VITE_API_BASE_URL = '/backend';
const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true }, appType: 'custom' });
const { defaultConfig, validateConfig, makePlan, submitRun, processingProgress } = await vite.ssrLoadModule('/src/workload/simulation.ts');
after(async () => { await vite.close(); });
const config = () => structuredClone(defaultConfig);

test('validates distribution and size and builds supported scenarios', () => {
  const c = config();
  assert.equal(validateConfig(c), null);
  c.distribution.email = 99;
  assert.match(validateConfig(c), /100%/);
  c.size = 10001;
  assert.match(validateConfig(c), /10,000/);
  const plan = makePlan({ ...config(), size: 100, retry: true, permanent: true });
  assert.equal(plan.filter(j => j.type === 'email').length, 40);
  assert.equal(plan.filter(j => j.type === 'report').length, 30);
  assert.equal(plan.filter(j => j.type === 'webhook').length, 30);
  assert.deepEqual(new Set(plan.map(j => j.simulation)), new Set(['success', 'retry', 'permanent']));
  assert.equal(makePlan({ ...config(), size: 1, distribution: { email: 50, report: 50, webhook: 0 } })[0].type, 'email');
});

test('submits with stable duplicate keys and bounded concurrent requests', async () => {
  const original = globalThis.fetch;
  const keys = [];
  let active = 0, peak = 0;
  globalThis.fetch = async (_url, options) => {
    active++; peak = Math.max(peak, active);
    keys.push(options.headers.get('Idempotency-Key'));
    assert.equal(options.headers.get('X-Client-ID'), 'run-test');
    assert.equal(JSON.parse(options.body).simulation, 'success');
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    return Response.json({ data: { jobId: 'test', status: 'queued' } }, { status: 202 });
  };
  try {
    let accepted = [];
    await submitRun({ id: 'run-test', config: { ...config(), size: 8, duplicates: true }, accepted: [], state: 'submitting' }, new AbortController().signal, value => { accepted = value; });
    assert.equal(accepted.length, 8);
    assert.equal(keys.length, 16);
    assert.equal(new Set(keys).size, 8);
    assert.ok(peak <= 4);
  } finally { globalThis.fetch = original; }
});

test('preserves acknowledged jobs when submission fails', async () => {
  const original = globalThis.fetch;
  let calls = 0, accepted = [];
  globalThis.fetch = async () => ++calls === 1
    ? Response.json({ data: { jobId: 'test', status: 'queued' } }, { status: 202 })
    : Response.json({ error: { message: 'Invalid payload' } }, { status: 400 });
  try {
    await assert.rejects(submitRun({ id: 'run-test', config: { ...config(), size: 5 }, accepted: [], state: 'submitting' },
      new AbortController().signal, value => { accepted = value; }), /Invalid payload/);
    assert.ok(accepted.length >= 1 && accepted.length < 5);
  } finally { globalThis.fetch = original; }
});

test('processing progress only counts confirmed terminal backend states', () => {
  assert.deepEqual(processingProgress(null), { total: 0, finished: 0, percent: 0 });
  assert.deepEqual(processingProgress({ total: 10, counts: {
    queued: 3, processing: 2, retrying: 1, completed: 2, failed: 1, cancelled: 1, scheduled: 0,
  } }), { total: 10, finished: 4, percent: 40 });
});

test('overview polling requests use the current run scope', async () => {
  const { getOverview } = await vite.ssrLoadModule('/src/api/workloads.ts');
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/backend/api/v1/monitoring/overview');
    assert.equal(options.headers.get('X-Client-ID'), 'run-test');
    return Response.json({ data: { total: 7 } });
  };
  try { assert.deepEqual(await getOverview('run-test', new AbortController().signal), { total: 7 }); }
  finally { globalThis.fetch = original; }
});
