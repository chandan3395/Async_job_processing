import { useRef, useState } from 'react';
import { Activity, CheckCircle2, Clock3, FileText, Layers3, Link, Mail, Pause, Play, RotateCcw, Settings, TrendingUp, TriangleAlert, Zap } from 'lucide-react';
import type { JobType } from '../api/workloads';
import { Button, ErrorMessage, Panel } from '../components/ui';
import { ProcessingFlow } from '../components/ProcessingFlow';
import { defaultConfig, validateConfig, processingProgress, type Configuration } from '../workload/simulation';
import { useSimulation } from '../workload/useSimulation';
import './workload.css';

const kinds: { value: JobType | 'mixed'; label: string; icon: typeof Zap }[] = [
  { value: 'mixed', label: 'Mixed', icon: Layers3 }, { value: 'email', label: 'Email', icon: Mail },
  { value: 'report', label: 'Report', icon: FileText }, { value: 'webhook', label: 'Webhook', icon: Link },
];
const scenarios = [
  { key: 'duplicates' as const, label: 'Duplicate Requests', hint: 'Repeat each request with its original idempotency key.' },
  { key: 'retry' as const, label: 'Retryable Failures', hint: 'A subset fails once, then succeeds.' },
  { key: 'permanent' as const, label: 'Permanent Failures', hint: 'A subset fails and enters the DLQ.' },
];
const format = (n: number) => n.toLocaleString();
export function WorkloadGenerator() {
  const [config, setConfig] = useState<Configuration>(defaultConfig);
  const [advanced, setAdvanced] = useState(false);
  const { run, overview, pollError, message, delayed, start, pause, reset } = useSimulation();
  const clickLock = useRef(false);
  const validation = validateConfig(config);
  const locked = !!run && run.state !== 'submitted';
  const submitting = run?.state === 'submitting';
  async function launch(resume = false) {
    if (clickLock.current) return;
    clickLock.current = true;
    try { await start(resume ? undefined : config); } finally { clickLock.current = false; }
  }
  const metrics = [
    { label: 'Total Jobs', value: overview?.total, icon: Layers3, tone: 'purple' },
    { label: 'Queued', value: overview ? overview.counts.queued + overview.counts.scheduled + overview.counts.retrying : undefined, icon: Play, tone: 'blue' },
    { label: 'Processing', value: overview?.counts.processing, icon: Activity, tone: 'amber' },
    { label: 'Completed', value: overview?.counts.completed, icon: CheckCircle2, tone: 'green' },
    { label: 'Failed', value: overview?.counts.failed, icon: TriangleAlert, tone: 'red' },
    { label: 'DLQ', value: overview?.dlq.open, icon: TriangleAlert, tone: 'purple' },
  ];
  const { total, finished, percent } = processingProgress(overview);
  const accepted = run?.accepted.length ?? 0;
  const workersDown = overview?.workers.available && overview.workers.counts && Object.values(overview.workers.counts).some(n => n === 0);
  return <div className="workload-layout">
    <Panel className="config-panel">
      <div className="section-heading"><div className="section-icon"><Settings size={21} /></div><h2>Simulation Configuration</h2></div>
      <fieldset disabled={locked} className="config-fields">
        <label className="field" htmlFor="job-count"><span>Total Jobs</span>
          <select id="job-count" value={config.size} onChange={e => setConfig({ ...config, size: Number(e.target.value) })}>
            {[100, 1000, 5000, 10000].map(n => <option key={n} value={n}>{format(n)}</option>)}
          </select>
        </label>
        <div className="config-group"><span className="field-title">Job Type</span>
          <div className="type-options">{kinds.map(({ value, label, icon: Icon }) => <button type="button" key={value} aria-pressed={config.type === value}
            className={config.type === value ? 'type-option selected' : 'type-option'} onClick={() => setConfig({ ...config, type: value })}><Icon size={18} />{label}</button>)}</div>
        </div>
        {config.type === 'mixed' && <div className="config-group"><span className="field-title">Job Distribution</span>
          <div className="distribution">{kinds.slice(1).map(({ value, label, icon: Icon }) => {
            const type = value as JobType;
            return <label key={type}><Icon size={17} /><span>{label}</span>
              <input aria-label={`${label} percentage`} type="number" min="0" max="100" value={config.distribution[type]}
                onChange={e => setConfig({ ...config, distribution: { ...config.distribution, [type]: Number(e.target.value) } })} /><span>%</span>
            </label>;
          })}</div>
        </div>}
        <div className="config-group"><span className="field-title">Test Scenarios</span>
          <div className="scenario-list">{scenarios.map(({ key, label, hint }) => <label key={key} title={hint}>
            <input type="checkbox" checked={config[key]} onChange={e => setConfig({ ...config, [key]: e.target.checked })} /><span>{label}</span>
          </label>)}</div>
        </div>
      </fieldset>
      <button className="advanced-toggle" type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>Advanced Options <span>{advanced ? '−' : '+'}</span></button>
      {advanced && <p className="advanced-note">Four submission lanes. Each job type is paced to 200 requests per minute. Larger runs can take many minutes.</p>}
      {validation && <ErrorMessage message={validation} />}
      {submitting ? <Button variant="secondary" className="start-button" onClick={pause}><Pause size={18} /> Pause Submission</Button>
        : locked ? <Button className="start-button" onClick={() => void launch(true)}><Play size={18} /> Resume Submission</Button>
        : <Button className="start-button" disabled={!!validation} onClick={() => void launch()}><Play size={18} fill="currentColor" /> Start Simulation</Button>}
      {run && !submitting && <button className="reset-button" type="button" onClick={reset}><RotateCcw size={14} /> Clear run</button>}
    </Panel>
    <div className="workload-results">
      <ProcessingFlow overview={overview} submitting={submitting} />
      {message && <ErrorMessage message={message} />}
      {pollError && <ErrorMessage message={`Monitoring unavailable: ${pollError} Retrying automatically.${overview ? ' Displayed metrics are from the last successful poll.' : ''}`} />}
      {workersDown && <div className="notice">One or more worker types have no recent heartbeat. Jobs may wait.</div>}
      {delayed && <div className="notice">No change in job counts for 60 seconds. Processing may be delayed.</div>}
      <div className="metric-grid">{metrics.map(({ label, value, icon: Icon, tone }) => <Panel className="metric-card" key={label}>
        <span className={`metric-icon ${tone}`}><Icon size={19} /></span><div><span>{label}</span><strong>{value === undefined ? '—' : format(value)}</strong></div>
      </Panel>)}</div>
      <Panel className="progress-panel">
        <div className="progress-heading"><h2>Overall Progress</h2><strong>{overview ? `${format(finished)} / ${format(total)} (${percent}%)` : 'Awaiting data'}</strong></div>
        <div className="progress-track" role="progressbar" aria-label="Processing progress" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${percent}%` }} /></div>
        <p className="progress-note">Submitted {format(accepted)}{run ? ` of ${format(run.config.size)}` : ''} · Processing progress includes completed, failed and cancelled jobs.</p>
        {run && <div className="run-id">Run ID <code>{run.id}</code></div>}
        <div className="stat-row">
          <div><TrendingUp size={20} /><span>Throughput<strong>{overview ? `${format(overview.lastMinute.throughputPerMinute)} jobs/min` : '—'}</strong></span></div>
          <div><Clock3 size={20} /><span>Avg. Processing Time<strong>{overview?.lastMinute.averageAttemptMs == null ? '—' : `${(overview.lastMinute.averageAttemptMs / 1000).toFixed(2)} s`}</strong></span></div>
          <div><CheckCircle2 size={20} /><span>Success Rate<strong>{overview?.lastMinute.successRate == null ? '—' : `${(overview.lastMinute.successRate * 100).toFixed(1)}%`}</strong></span></div>
        </div>
        <small className="progress-note">Metrics cover the last minute. Submission acceptance is tracked separately.</small>
      </Panel>
    </div>
  </div>;
}
