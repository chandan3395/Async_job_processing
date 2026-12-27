import { useState, type ReactNode } from 'react';
import {
  ArrowRight, CheckCircle2, Cloud, Database, FileStack, Globe, Layers3, ListOrdered,
  Mail, Network, RefreshCw, Server, ShieldCheck, TriangleAlert, Users, Waypoints,
  Zap, type LucideIcon,
} from 'lucide-react';
import { Panel } from '../components/ui';
import { components, features, steps, type ComponentId } from './architectureData';
import './architecture.css';

const icons: Record<ComponentId, LucideIcon> = {
  client: Users, api: Server, database: Database, outbox: FileStack,
  publisher: Waypoints, queue: Layers3, workers: Network, leases: ShieldCheck,
  provider: Cloud, success: CheckCircle2, retry: RefreshCw, dlq: TriangleAlert, replay: RefreshCw,
};

const stages: { id: ComponentId; caption: string }[] = [
  { id: 'client', caption: 'Job submission' },
  { id: 'api', caption: 'Validate & accept' },
  { id: 'database', caption: 'Durable state' },
  { id: 'publisher', caption: 'Claim & publish' },
  { id: 'queue', caption: 'Job queues' },
  { id: 'workers', caption: 'Process jobs' },
  { id: 'provider', caption: 'Demo mode' },
];

function ComponentButton({ id, selected, onSelect, children }: {
  id: ComponentId; selected: ComponentId; onSelect: (id: ComponentId) => void; children?: ReactNode;
}) {
  const Icon = icons[id];
  return <button type="button" className={`arch-node ${selected === id ? 'selected' : ''} arch-node-${id}`}
    aria-pressed={selected === id} onClick={() => onSelect(id)}>
    <Icon size={25} strokeWidth={1.8} aria-hidden="true" />
    <strong>{components[id].title}</strong>
    {children}
  </button>;
}

export function ArchitectureFlow() {
  const [selected, setSelected] = useState<ComponentId>('outbox');
  const SelectedIcon = icons[selected];
  const select = (id: ComponentId) => setSelected(id);

  return <div className="architecture-page">
    <Panel className="arch-diagram" >
      <div className="arch-bands" aria-hidden="true">
        <span>Job ingestion</span><span>Durable storage</span><span>Queue & processing</span><span>Provider</span>
      </div>
      <div className="arch-stages" aria-label="Job processing components">
        {stages.map(({ id, caption }, index) => <div className="arch-stage" key={id}>
          <span className="arch-number" aria-hidden="true">{index + 1}</span>
          <ComponentButton id={id} selected={selected} onSelect={select}>
            <small>{caption}</small>
            {id === 'workers' && <span className="arch-worker-types"><span><Mail size={12} /> Email</span><span><FileStack size={12} /> Report</span><span><Globe size={12} /> Webhook</span></span>}
          </ComponentButton>
          {id === 'database' && <ComponentButton id="outbox" selected={selected} onSelect={select}><small>Event to publish</small></ComponentButton>}
          {index < stages.length - 1 && <span className="arch-arrow" aria-hidden="true"><ArrowRight size={19} /></span>}
        </div>)}
      </div>
      <svg className="arch-return-lines" viewBox="0 0 1000 84" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="arch-success-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6 Z" fill="var(--success)" /></marker>
          <marker id="arch-retry-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6 Z" fill="var(--warning)" /></marker>
          <marker id="arch-failure-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6 Z" fill="var(--failure)" /></marker>
        </defs>
        <path d="M929 0 V18 Q929 24 923 24 H363 Q357 24 357 18 V0" className="return-success" markerEnd="url(#arch-success-arrow)" />
        <path d="M786 0 V42 Q786 48 780 48 H649 Q643 48 643 42 V0" className="return-retry" markerEnd="url(#arch-retry-arrow)" />
        <path d="M798 0 V68 Q798 76 790 76 H373 Q365 76 365 68 V0" className="return-failure" markerEnd="url(#arch-failure-arrow)" />
      </svg>
      <div className="arch-paths" aria-label="Processing outcomes">
        {([
          ['success', 'Success', 'Worker records completion in PostgreSQL'],
          ['retry', 'Retry', 'Backoff returns work to the queue'],
          ['dlq', 'DLQ', 'Terminal failure is recorded durably'],
          ['replay', 'Replay', 'New run returns through the outbox'],
        ] as const).map(([id, label, text]) => {
          const Icon = icons[id];
          return <button key={id} type="button" className={`arch-path arch-path-${id} ${selected === id ? 'selected' : ''}`}
            aria-pressed={selected === id} onClick={() => select(id)}>
            <Icon size={16} aria-hidden="true" /><strong>{label}</strong><span>{text}</span>
          </button>;
        })}
      </div>
      <div className="arch-inspector" aria-live="polite">
        <div className="arch-inspector-icon"><SelectedIcon size={21} /></div>
        <div><span className="arch-hint">Component details</span><h2>{components[selected].title}</h2><p>{components[selected].description}</p></div>
      </div>
    </Panel>
    <div className="arch-bottom">
      <Panel className="arch-steps">
        <h2><ListOrdered size={21} /> How It Works <span>– Step by Step</span></h2>
        <ol>{steps.map((step, index) => <li key={step.title}>
          <button type="button" onClick={() => select(step.component)} className="arch-step-button">
            <span className="arch-step-number">{index + 1}</span>
            <span><strong>{step.title}</strong> · {step.text}</span>
          </button>
        </li>)}</ol>
      </Panel>
      <Panel className="arch-features">
        <h2><Zap size={21} /> Key Features Demonstrated</h2>
        <div className="arch-feature-grid">{features.map(id => {
          const Icon = icons[id];
          return <button type="button" key={id} aria-pressed={selected === id}
            className={`arch-feature ${selected === id ? 'selected' : ''}`} onClick={() => select(id)}>
            <span className="arch-feature-icon"><Icon size={19} /></span><strong>{components[id].title}</strong>
          </button>;
        })}</div>
        <p className="arch-feature-note">Select any component or path to explore its responsibility. This diagram describes the architecture.</p>
      </Panel>
    </div>
  </div>;
}
