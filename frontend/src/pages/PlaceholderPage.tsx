import type { NavigationItem } from '../navigation';
import { Panel } from '../components/ui';

export function PlaceholderPage({ item }: { item: NavigationItem }) {
  const Icon = item.icon;
  return (
    <Panel className="placeholder-panel">
      <div className="placeholder-icon"><Icon size={32} strokeWidth={1.7} /></div>
      <div className="eyebrow">Workspace module</div>
      <h2>{item.label}</h2>
      <p>{item.description}</p>
      <span className="placeholder-note">Page foundation ready</span>
    </Panel>
  );
}
