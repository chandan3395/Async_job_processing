import { useState } from 'react';
import { Layers3, Menu, X } from 'lucide-react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { navigation } from '../navigation';
import { PageHeader } from './ui';

export function Sidebar({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  return (
    <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
      <div className="brand">
        <div className="brand-mark"><Layers3 size={29} strokeWidth={2.4} /></div>
        <div><strong>Async Job Processing</strong><span className="brand-tag">Demo</span></div>
      </div>
      <nav aria-label="Main navigation">
        <div className="nav-label">Workspace</div>
        {navigation.map(({ path, label, icon: Icon }) => (
          <NavLink key={path} to={path} onClick={onNavigate} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <Icon size={20} strokeWidth={1.9} /><span>{label}</span>
          </NavLink>
        ))}
      </nav>
      <div className="sidebar-footer"><span className="footer-dot" /> Processing workspace</div>
    </aside>
  );
}

export function AppLayout() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const current = navigation.find(item => item.path === location.pathname);
  return (
    <div className="app-shell">
      {open && <button className="nav-overlay" aria-label="Close navigation" onClick={() => setOpen(false)} />}
      <Sidebar open={open} onNavigate={() => setOpen(false)} />
      <div className="workspace">
        <header className="topbar">
          <button className="menu-toggle" aria-label={open ? 'Close navigation' : 'Open navigation'} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <X size={21} /> : <Menu size={21} />}
          </button>
          {current && <PageHeader title={current.label} description={current.description} icon={<current.icon size={25} />} />}
          <span className="workspace-tag"><span /> Demo workspace</span>
        </header>
        <main className="main-content"><Outlet /></main>
      </div>
    </div>
  );
}
