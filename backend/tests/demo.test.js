import { expect, test } from '@jest/globals';
import { createAdapter } from '../src/modules/providers.js';
import { validateSubmission } from '../src/modules/jobs/validation.js';

const input = { type: 'email', payload: { to: 'demo@example.test', subject: 'Demo', text: 'Hello' } };
const env = { DEMO_SIMULATION: 'true', EMAIL_MODE: 'resend' };
const context = { key: 'run-test', signal: new AbortController().signal };

test('simulation scenarios are opt in and affect the fingerprinted payload', () => {
  expect(() => validateSubmission({ ...input, simulation: 'retry' }, {})).toThrow();
  expect(validateSubmission({ ...input, simulation: 'retry' }, env).payload._simulation).toBe('retry');
  expect(() => validateSubmission({ ...input, simulation: 'unknown' }, env)).toThrow();
});

test.each(['email','report','webhook'])('%s sandbox never calls its external provider', async (type) => {
  const adapter = createAdapter(type, env);
  expect(adapter.provider).toBe(`${type}-sandbox`);
  await expect(adapter.execute({ _simulation: 'success' }, context)).resolves.toEqual({
    reference: 'sandbox-run-test', metadata: { simulated: true },
  });
  await expect(adapter.execute({ _simulation: 'retry' }, { ...context, attemptNumber: 1 })).rejects.toMatchObject({ permanent: false });
  await expect(adapter.execute({ _simulation: 'retry' }, { ...context, attemptNumber: 2 })).resolves.toMatchObject({ metadata: { simulated: true } });
  await expect(adapter.execute({ _simulation: 'permanent' }, context)).rejects.toMatchObject({ permanent: true });
  await expect(adapter.execute({ _simulation: 'permanent' }, { ...context, replayId: 'replay' })).resolves.toMatchObject({ reference: 'sandbox-run-test' });
  await expect(adapter.execute({ _simulation: 'retry' }, { ...context, attemptNumber: 1, replayId: 'replay' })).resolves.toMatchObject({ metadata: { simulated: true } });
});
