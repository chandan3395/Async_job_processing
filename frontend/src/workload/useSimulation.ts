import { useEffect, useRef, useState } from 'react';
import { getOverview, type Overview } from '../api/workloads';
import { submitRun, validateConfig, type Configuration, type Run } from './simulation';

const storageKey = 'async-job-demo-run-v1';
function restore(): Run | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const run = JSON.parse(raw) as Run;
    if (!run.id || !Array.isArray(run.accepted) || validateConfig(run.config)) return null;
    return { ...run, state: run.state === 'submitting' ? 'paused' : run.state };
  } catch { return null; }
}
function persist(run: Run) {
  try { sessionStorage.setItem(storageKey, JSON.stringify(run)); } catch { /* Storage may be disabled. */ }
}
export function useSimulation() {
  const [run, setRun] = useState<Run | null>(restore);
  const current = useRef(run);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const [message, setMessage] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [delayed, setDelayed] = useState(false);
  const activity = overview ? `${overview.total}:${JSON.stringify(overview.counts)}` : '';
  const pending = !!overview && overview.total > overview.counts.completed + overview.counts.failed + overview.counts.cancelled;
  useEffect(() => {
    setDelayed(false);
    if (!pending) return;
    const timer = setTimeout(() => setDelayed(true), 60000);
    return () => clearTimeout(timer);
  }, [activity, pending, run?.id]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      if (current.current) persist({ ...current.current, state: current.current.state === 'submitting' ? 'paused' : current.current.state });
    };
  }, []);
  useEffect(() => {
    if (!run?.id) return;
    let stopped = false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await getOverview(run!.id, abort.signal);
        if (!stopped) { setOverview(result); setPollError(null); }
      } catch (error) {
        if (!stopped) setPollError(error instanceof Error ? error.message : 'Monitoring unavailable.');
      } finally { if (!stopped) timer = setTimeout(poll, 4000); }
    }
    void poll();
    return () => { stopped = true; abort.abort(); clearTimeout(timer); };
  }, [run?.id]);
  function publish(next: Run) {
    current.current = next; persist(next);
    if (mounted.current) setRun({ ...next });
  }
  async function start(config?: Configuration) {
    if (controller.current) return;
    const previous = current.current;
    if (config && validateConfig(config)) { setMessage(validateConfig(config)); return; }
    if (config && previous && previous.state !== 'submitted') return;
    const next: Run | null = config ? { id: crypto.randomUUID(), config: structuredClone(config), accepted: [], state: 'submitting' } : previous;
    if (!next || next.state === 'submitted') return;
    const abort = new AbortController();
    controller.current = abort;
    setMessage(null);
    if (config) { setOverview(null); setPollError(null); }
    publish({ ...next, state: 'submitting' });
    let lastPaint = 0;
    let latest = next;
    try {
      await submitRun(next, abort.signal, (accepted, info) => {
        latest = { ...next, accepted, state: 'submitting' };
        current.current = latest;
        if (Date.now() - lastPaint > 700 || info) {
          lastPaint = Date.now(); publish(latest);
          if (info && mounted.current) setMessage(info);
        }
      });
      publish({ ...latest, state: 'submitted' });
      if (mounted.current) setMessage(null);
    } catch (error) {
      publish({ ...latest, state: 'paused' });
      if (mounted.current) setMessage(abort.signal.aborted ? 'Submission paused. Resume using the same request keys.' : error instanceof Error ? error.message : 'Submission interrupted.');
    } finally { if (controller.current === abort) controller.current = null; }
  }
  function reset() {
    if (controller.current) return;
    current.current = null; setRun(null); setOverview(null); setPollError(null); setMessage(null);
    try { sessionStorage.removeItem(storageKey); } catch { /* Optional storage. */ }
  }
  return { run, overview, pollError, message, delayed, start, pause: () => controller.current?.abort(), reset };
}
