import { expect, jest, test } from '@jest/globals';
import { closeWorker } from '../src/workers/runtime.js';

test('worker drains before infrastructure closes', async () => {
  const events = [];
  let release;
  const worker = { close: () => new Promise((resolve) => { release = () => { events.push('drained'); resolve(); }; }) };
  const closing = closeWorker(worker, async () => { events.push('infrastructure'); });
  await Promise.resolve();
  expect(events).toEqual([]);
  release(); await closing;
  expect(events).toEqual(['drained', 'infrastructure']);
});

test.each(['worker', 'infrastructure', 'both'])('cleanup is attempted and errors sanitized when %s fails', async (failure) => {
  const worker = { close: jest.fn(() => { if (failure !== 'infrastructure') throw new Error('private driver details'); }) };
  const infrastructure = jest.fn(async () => { if (failure !== 'worker') throw new Error('private database details'); });
  await expect(closeWorker(worker, infrastructure)).rejects.toThrow(/^Worker shutdown failed$/);
  expect(worker.close).toHaveBeenCalledTimes(1);
  expect(infrastructure).toHaveBeenCalledTimes(1);
});
