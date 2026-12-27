import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes, type InputHTMLAttributes, type SelectHTMLAttributes } from 'react';
import { AlertCircle, Inbox, LoaderCircle } from 'lucide-react';

export function PageHeader({ title, description, icon }: { title: string; description: string; icon?: ReactNode }) {
  return <div className="page-header">{icon && <div className="header-icon">{icon}</div>}<div><h1>{title}</h1><p>{description}</p></div></div>;
}
export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' }) {
  return <button type="button" className={`button button-${variant} ${className}`} {...props} />;
}
export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`panel ${className}`}>{children}</section>;
}
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return <Panel className="card"><h3>{title}</h3>{children}</Panel>;
}
export function StatusBadge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'success' | 'warning' | 'failure' | 'neutral' | 'accent' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
export function Input({ label, id, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; id: string }) {
  return <label className="field" htmlFor={id}><span>{label}</span><input id={id} {...props} /></label>;
}
export function Dropdown({ label, id, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; id: string; children: ReactNode }) {
  return <label className="field" htmlFor={id}><span>{label}</span><select id={id} {...props}>{children}</select></label>;
}
export function Table({ headings, rows, caption }: { headings: string[]; rows: ReactNode[][]; caption: string }) {
  return <div className="table-scroll"><table><caption className="sr-only">{caption}</caption><thead><tr>{headings.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table></div>;
}
export function Loading({ label = 'Loading' }: { label?: string }) {
  return <div className="feedback" role="status"><LoaderCircle className="spinner" size={20} />{label}</div>;
}
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="feedback empty-state"><Inbox size={24} /><strong>{title}</strong>{children && <span>{children}</span>}</div>;
}
export function ErrorMessage({ message }: { message: string }) {
  return <div className="error-message" role="alert"><AlertCircle size={18} />{message}</div>;
}
export function ConfirmDialog({ open, title, children, onConfirm, onCancel }: { open: boolean; title: string; children: ReactNode; onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return <dialog ref={ref} className="confirm-dialog" onCancel={onCancel} aria-label={title}>
    <h2>{title}</h2><div>{children}</div>
    <div className="dialog-actions"><Button variant="secondary" onClick={onCancel}>Cancel</Button><Button onClick={onConfirm}>Confirm</Button></div>
  </dialog>;
}
