import test from 'node:test';
import assert from 'node:assert/strict';
import { isJobId, jobListPath } from '../src/api/jobQuery.ts';

test('job list uses only supported query parameters and encodes cursors', () => {
  const path = jobListPath({ type: 'email', status: 'processing', jobId: '', cursor: 'a+b/=' });
  const url = new URL(path, 'http://localhost');
  assert.equal(url.pathname, '/api/v1/jobs');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    limit: '20', type: 'email', status: 'processing', cursor: 'a+b/=',
  });
});

test('search accepts full UUIDs and rejects partial IDs', () => {
  const id = '11ddea7a-feeb-4d40-9615-36d4185dcf8f';
  assert.equal(isJobId(id), true);
  assert.equal(isJobId(id.slice(0, 8)), false);
  const url = new URL(jobListPath({ type: '', status: '', jobId: id, cursor: null }), 'http://localhost');
  assert.deepEqual(Object.fromEntries(url.searchParams), { limit: '20', jobId: id });
});
