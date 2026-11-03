import { ScrollText } from 'lucide-react';
import { Badge, Card, EmptyState, PageHeader, SectionTitle, TableWrap, formatDate } from './components.js';
import type { ViewProps } from './types.js';

function json(value: unknown) {
  if (value === null || value === undefined) return '—';
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

export function AuditView({ data, lang, text }: ViewProps) {
  const entries = data.audit || [];
  return <div className="view-stack">
    <PageHeader title={text('auditLog')} subtitle={text('auditSummary')} action={<Badge kind="info">{entries.length} · {lang === 'ar' ? 'أحدث السجلات' : 'latest records'}</Badge>}/>
    <Card>
      <SectionTitle><ScrollText size={17}/>{text('auditLog')}</SectionTitle>
      {entries.length === 0 ? <EmptyState title={text('auditEmpty')}/> : <TableWrap>
        <thead><tr><th>{text('createdAt')}</th><th>{text('actor')}</th><th>{text('action')}</th><th>{text('entity')}</th><th>{lang === 'ar' ? 'التغييرات' : 'Changes'}</th></tr></thead>
        <tbody>{entries.map((entry: any) => <tr key={entry.id}>
          <td>{formatDate(entry.createdAt, lang)}</td>
          <td>{entry.actorName || entry.actorEmail || entry.actorId}</td>
          <td><Badge kind="neutral">{entry.action}</Badge></td>
          <td><span>{entry.entity}</span><small className="audit-entity-id">{entry.entityId}</small></td>
          <td><div className="audit-change-grid">
            <details className="audit-details"><summary>{text('before')}</summary><pre className="audit-json">{json(entry.before)}</pre></details>
            <details className="audit-details"><summary>{text('after')}</summary><pre className="audit-json">{json(entry.after)}</pre></details>
          </div></td>
        </tr>)}</tbody>
      </TableWrap>}
    </Card>
  </div>;
}
