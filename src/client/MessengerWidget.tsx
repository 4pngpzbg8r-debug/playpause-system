import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Send, Users, X } from 'lucide-react';
import { api, idempotencyKey } from './api.js';
import { Badge, Button, EmptyState, Field, Select, Textarea, formatDate } from './components.js';
import type { ViewProps } from './types.js';

const txt = (lang: string, en: string, ar: string) => lang === 'ar' ? ar : en;
const communicationIcon = new URL('../images/Chat Icon.png', import.meta.url).href;
type Recipient = { id: string; name: string; role: string };

export function MessengerWidget({ user, data, lang, text, refresh, notify }: ViewProps) {
  const [open, setOpen] = useState(false); const [channel, setChannel] = useState<'team' | 'kids' | 'cafe' | 'direct'>('team');
  const [recipientId, setRecipientId] = useState(''); const [recipients, setRecipients] = useState<Recipient[]>([]); const [body, setBody] = useState(''); const [busy, setBusy] = useState(false); const [recipientError, setRecipientError] = useState('');
  const listRef = useRef<HTMLDivElement>(null); const markedIds = useRef(new Set<string>());
  const channels = user.role === 'management' ? ['team', 'kids', 'cafe'] as const : ['team', user.role === 'kids_cashier' ? 'kids' : 'cafe'] as const;
  const messages = data.messages || [];
  const visible = useMemo(() => messages.filter((message: any) => channel === 'direct'
    ? message.channel === 'direct' && (message.senderId === recipientId || message.recipientId === recipientId)
    : message.channel === channel), [messages, channel, recipientId]);
  const selectedRecipient = recipients.find((entry) => entry.id === recipientId);
  const unreadCount = messages.filter((message: any) => message.unread).length;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api<any>('/api/public/messages/recipients').then((result) => {
      if (cancelled) return;
      const list = result.recipients || []; setRecipients(list); setRecipientError('');
      setRecipientId((current) => current || list[0]?.id || '');
    }).catch((error: any) => { if (!cancelled) setRecipientError(error.message || txt(lang, 'Could not load staff recipients.', 'تعذر تحميل مستلمي الرسائل.')); });
    return () => { cancelled = true; };
  }, [open, lang]);

  useEffect(() => {
    if (!open) return;
    const unread = visible.filter((message: any) => message.senderId !== user.id && message.unread && !markedIds.current.has(message.id));
    if (unread.length === 0) return;
    unread.forEach((message: any) => markedIds.current.add(message.id));
    void api('/api/public/messages/read', { method: 'POST', body: JSON.stringify({ ids: unread.map((message: any) => message.id) }) })
      .then(() => refresh())
      .catch(() => unread.forEach((message: any) => markedIds.current.delete(message.id)));
  }, [open, visible, user.id, refresh]);

  useEffect(() => { if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }, [open, visible.length, channel, recipientId]);
  const send = async (event: FormEvent) => {
    event.preventDefault(); const message = body.trim(); if (!message || busy) return;
    if (channel === 'direct' && !recipientId) return notify(txt(lang, 'Choose an employee first.', 'اختر موظفاً أولاً.'), 'error');
    setBusy(true);
    try {
      const payload = channel === 'direct' ? { channel, body: message, recipientId } : { channel, body: message };
      await api('/api/public/messages', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify(payload) });
      setBody(''); await refresh(); notify(txt(lang, 'Message saved and delivered to its authorized audience.', 'تم حفظ الرسالة وإرسالها إلى الجمهور المصرح به.'), 'success');
    } catch (error: any) { notify(error.message || txt(lang, 'The message was not confirmed by the server.', 'لم يؤكد الخادم حفظ الرسالة.'), 'error'); }
    finally { setBusy(false); }
  };
  const roleName = (role: string) => text(role);

  return <div className="messenger-widget" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    {open && <section className="messenger-panel" role="dialog" aria-label={text('messages')} aria-modal="false">
      <header className="messenger-header"><div><strong>{text('messages')}</strong><small>{txt(lang, 'Saved across PLAYPAUSE devices', 'محفوظة ومتزامنة عبر أجهزة PLAYPAUSE')}</small></div><button type="button" className="icon-button" onClick={() => setOpen(false)} aria-label={text('close')}><X size={17}/></button></header>
      <div className="messenger-audience" role="tablist" aria-label={txt(lang, 'Conversation type', 'نوع المحادثة')}>
        {channels.map((entry) => <button role="tab" aria-selected={channel === entry} type="button" key={entry} className={channel === entry ? 'active' : ''} onClick={() => setChannel(entry)}>{entry === 'team' ? txt(lang, 'All staff', 'كل الفريق') : text(`${entry}Channel`)}</button>)}
        <button role="tab" aria-selected={channel === 'direct'} type="button" className={channel === 'direct' ? 'active' : ''} onClick={() => setChannel('direct')}><Users size={14}/>{txt(lang, 'Direct', 'مباشرة')}</button>
      </div>
      {channel === 'direct' && <Field label={txt(lang, 'Employee', 'الموظف')}><Select value={recipientId} onChange={(event) => setRecipientId(event.target.value)} disabled={recipients.length === 0}><option value="">{txt(lang, 'Choose an employee', 'اختر موظفاً')}</option>{recipients.map((recipient) => <option key={recipient.id} value={recipient.id}>{recipient.name} · {roleName(recipient.role)}</option>)}</Select></Field>}
      {recipientError && <p className="messenger-error">{recipientError}</p>}
      <p className="messenger-delivery-note">{txt(lang, 'Messages are saved centrally. Authorized staff can read them after they reconnect.', 'تُحفظ الرسائل مركزياً ويقرأها الموظفون المصرح لهم بعد عودتهم للاتصال.')}</p>
      <div ref={listRef} className="messenger-message-list" aria-live="polite">{visible.length === 0 ? <EmptyState title={txt(lang, 'No messages yet', 'لا توجد رسائل بعد')} detail={channel === 'direct' && !selectedRecipient ? txt(lang, 'Choose an authorized staff member.', 'اختر موظفاً مصرحاً به.') : txt(lang, 'Your saved conversation will appear here.', 'ستظهر المحادثة المحفوظة هنا.')}/> : visible.map((message: any) => <article key={message.id} className={`messenger-message ${message.senderId === user.id ? 'mine' : 'theirs'}`}><div className="messenger-message-meta"><b>{message.senderName || txt(lang, 'Staff', 'فريق العمل')}</b><time>{formatDate(message.createdAt, lang)}</time></div><p>{message.body}</p>{channel === 'direct' && message.senderId === user.id && <small className="read-receipt">{message.readAt ? txt(lang, 'Read', 'مقروءة') : txt(lang, 'Sent', 'مرسلة')}</small>}</article>)}</div>
      <form className="messenger-compose" onSubmit={(event) => void send(event)}><Field label={txt(lang, 'Write a message', 'اكتب رسالة')}><Textarea value={body} onChange={(event) => setBody(event.target.value)} rows={2} maxLength={2000} placeholder={txt(lang, 'Write a message for this audience…', 'اكتب رسالة لهذا الجمهور…')} required/></Field><Button type="submit" disabled={busy || !body.trim() || (channel === 'direct' && !recipientId)} loading={busy}><Send size={15}/>{text('sendMessage')}</Button></form>
    </section>}
    <button type="button" className={`floating-messenger-button ${open ? 'open' : ''}`} onClick={() => setOpen((current) => !current)} aria-label={text('messages')} aria-expanded={open} title={text('messages')}><img src={communicationIcon} alt="" /><span>{open ? txt(lang, 'Close', 'إغلاق') : text('messages')}</span>{unreadCount > 0 && <i className="messenger-unread">{Math.min(unreadCount, 99)}</i>}</button>
  </div>;
}
