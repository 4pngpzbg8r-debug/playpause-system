import type { ReactNode, InputHTMLAttributes, SelectHTMLAttributes, TextareaHTMLAttributes, ButtonHTMLAttributes } from 'react';
import { AlertCircle, CheckCircle2, CircleHelp, Loader2 } from 'lucide-react';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) { return <section className={`card ${className}`}>{children}</section>; }
export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) { return <div className="page-header"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action && <div className="page-header-action">{action}</div>}</div>; }
export function Button({ children, kind = 'primary', loading = false, className = '', type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'primary' | 'secondary' | 'quiet' | 'danger' | 'success'; loading?: boolean }) {
  return <button {...rest} className={`btn btn-${kind} ${className}`} type={type} disabled={rest.disabled || loading}><span>{loading && <Loader2 size={16} className="spin" aria-hidden="true"/>}{children}</span></button>;
}
export function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: ReactNode; className?: string }) { return <label className={`field ${className}`}><span className="field-label">{label}</span>{children}{hint && <small className="field-hint">{hint}</small>}</label>; }
export function Input({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) { return <input {...rest} className={`control ${className}`} />; }
export function Select({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) { return <select {...rest} className={`control ${className}`}>{children}</select>; }
export function Textarea({ className = '', ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) { return <textarea {...rest} className={`control ${className}`} />; }
export function Badge({ children, kind = 'neutral' }: { children: ReactNode; kind?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }) { return <span className={`badge badge-${kind}`}>{children}</span>; }
export function EmptyState({ title, detail }: { title: string; detail?: string }) { return <div className="empty-state"><CircleHelp size={21}/><strong>{title}</strong>{detail && <span>{detail}</span>}</div>; }
export function Alert({ children, kind = 'info' }: { children: ReactNode; kind?: 'info' | 'warning' | 'error' | 'success' }) { const Icon = kind === 'error' ? AlertCircle : kind === 'success' ? CheckCircle2 : CircleHelp; return <div className={`alert alert-${kind}`} role={kind === 'error' ? 'alert' : 'status'}><Icon size={18} aria-hidden="true"/><span>{children}</span></div>; }
export function SectionTitle({ children, extra }: { children: ReactNode; extra?: ReactNode }) { return <div className="section-title"><h2>{children}</h2>{extra}</div>; }
export function MoneyText({ minor, currency = 'EGP', lang = 'en' }: { minor: number; currency?: string; lang?: string }) {
  try { const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; return <>{new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en', { style: 'currency', currency, numberingSystem: 'latn' }).format(Number(minor) / (10 ** digits))}</>; }
  catch { return <>{currency} {Number(minor)}</>; }
}
export function TableWrap({ children }: { children: ReactNode }) { return <div className="table-wrap"><table>{children}</table></div>; }
export function formatDate(value: string | Date | null | undefined, lang: string = 'en') { if (!value) return '—'; const date = new Date(value); return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en', { dateStyle: 'medium', timeStyle: 'short', numberingSystem: 'latn' }).format(date); }
