import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, jest, test } from '@jest/globals';
import { runRenderRunner } from '../src/deploy/render-runner.js';

function harness() {
  const parent = new EventEmitter();
  parent.env = { NODE_ENV: 'production', DEMO_SIMULATION: 'true', RENDER_TEST_VALUE: 'forward-me' };
  const children = [];
  const spawnProcess = jest.fn((command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kills = [];
    child.close = (code = 0, signal = null) => {
      child.stdout.end();
      child.stderr.end();
      child.emit('close', code, signal);
    };
    child.kill = (signal) => {
      child.kills.push(signal);
      setImmediate(() => child.close(signal === 'SIGKILL' ? null : 0, signal));
      return true;
    };
    children.push({ command, args, options, child });
    return child;
  });
  const logger = { log: jest.fn(), error: jest.fn() };
  return { parent, env: parent.env, children, spawnProcess, logger };
}

async function startApplication(h) {
  const result = runRenderRunner({ ...h, env: h.env });
  h.children[0].child.close(0);
  await new Promise((resolve) => setImmediate(resolve));
  return { result };
}

test('migration failure prevents all application processes from starting', async () => {
  const h = harness();
  const result = runRenderRunner({ ...h, env: h.env });
  h.children[0].child.close(1);

  await expect(result).resolves.toBe(1);
  expect(h.children).toHaveLength(1);
  expect(h.logger.error).toHaveBeenCalledWith(expect.stringContaining('application startup cancelled'));
});

test('runs one migration and launches all five processes with the supplied environment', async () => {
  const h = harness();
  const { result } = await startApplication(h);

  expect(h.children.map(({ args }) => args[0])).toEqual([
    'src/database/migrate-cli.js',
    'src/api/server.js',
    'src/publisher/index.js',
    'src/workers/email.js',
    'src/workers/report.js',
    'src/workers/webhook.js',
  ]);
  for (const entry of h.children) {
    expect(entry.command).toBe(process.execPath);
    expect(entry.options.shell).toBe(false);
    expect(entry.options.env).toMatchObject(h.parent.env);
  }

  h.parent.emit('SIGTERM');
  await expect(result).resolves.toBe(0);
});

test('SIGTERM is forwarded to every running child and waits for graceful exits', async () => {
  const h = harness();
  const { result } = await startApplication(h);

  h.parent.emit('SIGTERM');
  await expect(result).resolves.toBe(0);
  for (const entry of h.children.slice(1)) expect(entry.child.kills).toEqual(['SIGTERM']);
});

test('an unexpected child exit stops siblings and returns a failure status', async () => {
  const h = harness();
  const { result } = await startApplication(h);

  const failedChild = h.children[2].child;
  failedChild.close(2);
  await expect(result).resolves.toBe(1);
  for (const entry of h.children.slice(1)) {
    if (entry.child === failedChild) expect(entry.child.kills).toEqual([]);
    else expect(entry.child.kills).toEqual(['SIGTERM']);
  }
  expect(h.logger.error).toHaveBeenCalledWith(expect.stringContaining('exited unexpectedly'));
});
