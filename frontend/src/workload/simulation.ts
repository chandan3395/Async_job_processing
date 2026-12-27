import { ApiError } from '../api/client';
import { submitJob, type JobInput, type JobType, type Scenario, type Overview } from '../api/workloads';

export type Distribution = Record<JobType, number>;
export interface Configuration {
  size: number; type: JobType | 'mixed'; distribution: Distribution;
  duplicates: boolean; retry: boolean; permanent: boolean;
}
export interface Run {
  id: string; config: Configuration; accepted: number[]; state: 'submitting' | 'paused' | 'submitted';
}
export const defaultConfig: Configuration = {
  size: 100, type: 'mixed', distribution: { email: 40, report: 30, webhook: 30 },
  duplicates: false, retry: false, permanent: false,
};
const types: JobType[] = ['email', 'report', 'webhook'];
export function processingProgress(overview: Overview | null) {
  if (!overview) return { total: 0, finished: 0, percent: 0 };
  const total = overview.total;
  const finished = overview.counts.completed + overview.counts.failed + overview.counts.cancelled;
  return { total, finished, percent: total ? Math.min(100, Math.round(finished / total * 100)) : 0 };
}
export function validateConfig(c: Configuration): string | null {
  if (!Number.isInteger(c.size) || c.size < 1 || c.size > 10000) return 'Choose between 1 and 10,000 jobs.';
  if (c.type === 'mixed' && (types.some(t => !Number.isInteger(c.distribution[t]) || c.distribution[t] < 0 || c.distribution[t] > 100)
    || types.reduce((sum, t) => sum + c.distribution[t], 0) !== 100)) return 'Mixed distribution must total 100%.';
  return null;
}
// Interleave types while preserving exact rounded distribution totals.
export function makePlan(c: Configuration): JobInput[] {
  const remaining = { email: c.size, report: 0, webhook: 0 };
  if (c.type === 'mixed') {
    const shares = types.map(type => ({ type, exact: c.size * c.distribution[type] / 100 }));
    for (const { type, exact } of shares) remaining[type] = Math.floor(exact);
    let extra = c.size - types.reduce((sum, type) => sum + remaining[type], 0);
    shares.sort((a, b) => (b.exact % 1) - (a.exact % 1));
    for (const { type } of shares) if (extra-- > 0) remaining[type]++;
  } else {
    remaining.email = 0; remaining[c.type] = c.size;
  }
  const plan: JobInput[] = [];
  const scenarios: Scenario[] = ['success', ...(c.retry ? ['retry' as const] : []), ...(c.permanent ? ['permanent' as const] : [])];
  while (plan.length < c.size) {
    for (const type of types) {
      if (!remaining[type]) continue;
      const index = plan.length;
      const payload = type === 'email' ? { to: 'demo@example.test', subject: 'Demo workload', text: 'Simulated email' }
        : type === 'report' ? { rows: [{ item: 'demo', number: index + 1 }] }
        : { url: 'https://example.test/demo', body: { event: 'demo', number: index + 1 } };
      plan.push({ type, payload, simulation: scenarios[index % scenarios.length] });
      remaining[type]--;
    }
  }
  return plan;
}
export function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}
// Shared by all submission lanes in a run. Count all requests conservatively.
export function createPacer() {
  const stamps: Record<JobType, number[]> = { email: [], report: [], webhook: [] };
  return async (type: JobType, signal: AbortSignal) => {
    while (true) {
      signal.throwIfAborted();
      const now = Date.now();
      stamps[type] = stamps[type].filter(t => now - t < 60000);
      if (stamps[type].length < 200) { stamps[type].push(now); return; }
      await wait(Math.max(50, 60000 - (now - stamps[type][0]) + 100), signal);
    }
  };
}
export async function submitRun(run: Run, signal: AbortSignal, update: (accepted: number[], message?: string) => void) {
  const plan = makePlan(run.config);
  const accepted = new Set(run.accepted);
  const pace = createPacer();
  let index = 0;
  let failure: Error | undefined;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  async function send(input: JobInput, key: string) {
    for (let attempt = 0; ; attempt++) {
      await pace(input.type, controller.signal);
      try { return await submitJob(run.id, key, input, controller.signal); }
      catch (error) {
        if (!(error instanceof ApiError) || (error.status !== null && ![429, 503].includes(error.status)) || attempt >= 4) throw error;
        const delay = Math.max(error.retryAfterMs, Math.min(30000, 1000 * 2 ** attempt));
        update([...accepted], `Backend busy or unavailable. Retrying in ${Math.ceil(delay / 1000)}s.`);
        await wait(delay, controller.signal);
      }
    }
  }
  async function lane() {
    while (!controller.signal.aborted) {
      while (index < plan.length && accepted.has(index)) index++;
      const i = index++;
      if (i >= plan.length) return;
      try {
        const key = `${run.id}-${i}`;
        await send(plan[i], key);
        if (run.config.duplicates) await send(plan[i], key);
        accepted.add(i);
        update([...accepted]);
      } catch (error) {
        if (!controller.signal.aborted) { failure = error instanceof Error ? error : new Error('Submission failed.'); controller.abort(); }
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, lane));
    if (failure) throw failure;
    signal.throwIfAborted();
  } finally { signal.removeEventListener('abort', abort); update([...accepted]); }
}
