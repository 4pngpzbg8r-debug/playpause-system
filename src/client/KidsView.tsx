import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Baby, Clock3, MessageCircle, Phone, Printer, Search, X } from 'lucide-react';
import { api, formatMoney, idempotencyKey, moneyMajorString, moneyMinor } from './api.js';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, SectionTitle, TableWrap, formatDate } from './components.js';
import { kidsReceiptMarkup, openReceiptPrint, type ReceiptPaper } from './receiptTemplates.js';
import type { ViewProps } from './types.js';

const methods = ['cash', 'instapay', 'card', 'other'] as const;
const durationOptions = Array.from({ length: 48 }, (_, index) => (index + 1) * 30);
function durationLabel(minutes: number, lang: 'ar' | 'en') {
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (lang === 'ar') {
    if (minutes === 30) return 'نصف ساعة';
    return `${hours ? `${hours} ساعة` : ''}${remainingMinutes ? ' ونصف' : ''}`;
  }
  if (minutes === 30) return '½ Hour';
  if (remainingMinutes === 30) return `${hours}½ Hours`;
  return `${hours} ${hours === 1 ? 'Hour' : 'Hours'}`;
}
function countdownText(ms: number) {
  const totalSeconds = Math.floor(Math.abs(ms) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${hours ? `${hours}h ` : ''}${minutes}m ${String(seconds).padStart(2, '0')}s`;
}
function waNumber(value: string) {
  const raw = value.trim();
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return digits;
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) return `20${digits.slice(1)}`;
  return digits.length <= 11 ? `20${digits}` : digits;
}

export function KidsView({ user, data, lang, text, refresh, notify }: ViewProps) {
  const currency = data.bootstrap?.pricing?.currency || 'EGP';
  const pricing = data.bootstrap?.pricing || {};
  const graceMinutes = Number(pricing.overtimeGraceMinutes ?? 15);
  const [childName, setChildName] = useState('');
  const [childAge, setChildAge] = useState('');
  const [parentName, setParentName] = useState('');
  const [phone, setPhone] = useState('');
  const [duration, setDuration] = useState('60');
  const [siblings, setSiblings] = useState('0');
  const [siblingNames, setSiblingNames] = useState<string[]>([]);
  const [companions, setCompanions] = useState('1');
  const [advance, setAdvance] = useState('0');
  const [method, setMethod] = useState('cash');
  const [customerId, setCustomerId] = useState('');
  const [membershipId, setMembershipId] = useState('');
  const [quote, setQuote] = useState<any>(null);
  const [quoteError, setQuoteError] = useState('');
  const [busy, setBusy] = useState(false);
  const [extendBy, setExtendBy] = useState<Record<string, string>>({});
  const [now, setNow] = useState(Date.now());
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = useState('');
  const [sessionSearch, setSessionSearch] = useState('');
  const [selectedTicket, setSelectedTicket] = useState<any>(null);
  const [ticketNotes, setTicketNotes] = useState('');
  const [checkoutTarget, setCheckoutTarget] = useState<any>(null);
  const [refundTarget, setRefundTarget] = useState<any>(null);
  const [receiptTarget, setReceiptTarget] = useState<any>(null);
  const [receiptPaper, setReceiptPaper] = useState<ReceiptPaper>('roll');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [customMessage, setCustomMessage] = useState<Record<string, string>>({});
  // `data.tickets` is already the full table (the sync job requests
  // `?status=all`), so history is derived from it instead of re-querying the
  // API on every refresh.
  const customers = data.customers || [];
  const members = data.memberships?.memberships || [];
  const active = useMemo(() => (data.tickets || []).filter((ticket: any) => ticket.status === 'active'), [data.tickets]);
  const overdue = useMemo(() => active.filter((ticket: any) => new Date(ticket.expectedEndAt).getTime() <= now).sort((a: any, b: any) => new Date(a.expectedEndAt).getTime() - new Date(b.expectedEndAt).getTime()), [active, now]);
  const fmt = (minor: number) => formatMoney(minor, currency, lang);
  const priceReady = Boolean(data.bootstrap?.pricing);

  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => {
    const durationMinutes = Number(duration);
    const siblingCount = Number(siblings);
    const companionCount = Number(companions);
    if (!priceReady || !Number.isInteger(durationMinutes) || durationMinutes < 30 || durationMinutes > 1440 || durationMinutes % 30 !== 0 ||
      !Number.isInteger(siblingCount) || siblingCount < 0 || siblingCount > 20 ||
      !Number.isInteger(companionCount) || companionCount < 0 || companionCount > 20) {
      setQuote(null);
      setQuoteError('');
      return;
    }

    let current = true;
    setQuote(null);
    setQuoteError('');
    const timer = window.setTimeout(() => {
      void api<any>('/api/public/kids/tickets/preview', {
        method: 'POST',
        body: JSON.stringify({ durationMinutes, siblings: siblingCount, companionCount, ...(customerId ? { customerId } : {}), ...(membershipId ? { membershipId } : {}) }),
      }).then((result) => {
        if (current) setQuote(result.quote);
      }).catch((error: any) => {
        if (current) setQuoteError(error.message || (lang === 'ar' ? 'تعذر تحديث معاينة السعر.' : 'Could not update the price preview.'));
      });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [companions, customerId, duration, lang, membershipId, priceReady, siblings]);
  const apiAction = async (fn: () => Promise<any>, success: string) => {
    setBusy(true);
    try { const result = await fn(); notify(success, 'success'); setQuote(null); await refresh(); return result; }
    catch (error: any) { notify(error.message || 'The server did not confirm this operation.', 'error'); return false; }
    finally { setBusy(false); }
  };

  const preview = async () => {
    setBusy(true);
    setQuoteError('');
    try {
      const result = await api<any>('/api/public/kids/tickets/preview', { method: 'POST', body: JSON.stringify({ durationMinutes: Number(duration), siblings: Number(siblings), companionCount: Number(companions), ...(customerId ? { customerId } : {}), ...(membershipId ? { membershipId } : {}) }) });
      setQuote(result.quote);
    } catch (error: any) { setQuote(null); setQuoteError(error.message); notify(error.message, 'error'); }
    finally { setBusy(false); }
  };

  const createTicket = async (event: FormEvent) => {
    event.preventDefault();
    const siblingCount = Number(siblings);
    const names = siblingNames.slice(0, siblingCount).map((name) => name.trim());
    if (siblingCount && (names.length !== siblingCount || names.some((name) => !name))) return notify(lang === 'ar' ? 'أدخل اسم كل شقيق أو أزل العدد غير المطلوب.' : 'Enter each sibling’s name or reduce the sibling count.', 'error');
    const printWindow = window.open('', '_blank', 'width=520,height=820');
    try {
      const advanceMinor = moneyMinor(advance || '0', currency);
      const saved = await apiAction(() => api('/api/public/kids/tickets', {
        method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() },
        body: JSON.stringify({ childName, childAge: childAge === '' ? null : Number(childAge), parentName: parentName || null, parentPhone: phone || null, durationMinutes: Number(duration), siblings: siblingCount, siblingNames: names, supervisors: Number(companions), companionCount: Number(companions), advanceMinor, paymentMethod: method, customerId: customerId || null, membershipId: membershipId || null }),
      }), lang === 'ar' ? 'تم حفظ التذكرة على الخادم.' : 'Ticket saved by the server.');
      if (saved) {
        if (saved.ticket && printWindow) {
          if (!openReceiptPrint(kidsReceiptMarkup(saved.ticket, lang, receiptPaper), lang === 'ar' ? 'تذكرة PLAYPAUSE للأطفال' : 'PLAYPAUSE Kids Area ticket', printWindow)) {
            printWindow.close();
            notify(lang === 'ar' ? 'تم حفظ التذكرة، لكن تعذر فتح الطباعة. استخدم زر الطباعة في قائمة التذاكر.' : 'Ticket saved, but printing could not start. Use the ticket’s print action in the list.', 'warning');
          }
        } else {
          printWindow?.close();
          if (!saved.ticket) notify(lang === 'ar' ? 'تم حفظ التذكرة، لكن لم تصل بيانات الطباعة من الخادم.' : 'Ticket saved, but the server did not return printable ticket details.', 'warning');
          else notify(lang === 'ar' ? 'تم حفظ التذكرة. اسمح بالنوافذ المنبثقة لطباعة التذكرة تلقائياً؛ يمكنك طباعتها من القائمة.' : 'Ticket saved. Allow pop-ups to print automatically; you can also print it from the ticket list.', 'warning');
        }
        setChildName(''); setChildAge(''); setParentName(''); setPhone(''); setSiblings('0'); setSiblingNames([]); setAdvance('0'); setQuote(null);
      } else printWindow?.close();
    } catch (error: any) { printWindow?.close(); notify(error.message, 'error'); }
  };

  const checkout = async () => {
    if (!checkoutTarget) return;
    const ticket = checkoutTarget;
    const saved = await apiAction(() => api(`/api/public/kids/tickets/${ticket.id}/checkout`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ paymentMethod: method }) }), lang === 'ar' ? 'تم إنهاء التذكرة وتسجيل الدفع.' : 'Ticket checked out and payment recorded.');
    if (saved) setCheckoutTarget(null);
  };

  const extend = async (ticket: any) => {
    const extraMinutes = Number(extendBy[ticket.id] || 30);
    if (!Number.isInteger(extraMinutes) || extraMinutes < 30 || extraMinutes > 1440 || extraMinutes % 30 !== 0) return notify(lang === 'ar' ? 'اختر تمديداً صحيحاً بخطوات 30 دقيقة.' : 'Choose a valid 30-minute extension increment.', 'error');
    await apiAction(() => api(`/api/public/kids/tickets/${ticket.id}/extend`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ extraMinutes }) }), lang === 'ar' ? 'تم تمديد وقت التذكرة.' : 'Ticket time extended.');
  };

  const openRefund = (ticket: any) => { setRefundTarget(ticket); setRefundAmount(moneyMajorString(ticket.paidMinor, ticket.currency)); setRefundReason(''); };
  const refund = async (event: FormEvent) => {
    event.preventDefault(); if (!refundTarget) return;
    if (refundReason.trim().length < 2) return notify(lang === 'ar' ? 'يجب إدخال سبب واضح للاسترداد.' : 'A clear refund reason is required.', 'error');
    let amountMinor: number; try { amountMinor = moneyMinor(refundAmount, refundTarget.currency); } catch (error: any) { return notify(error.message, 'error'); }
    const ticket = refundTarget;
    const saved = await apiAction(() => api(`/api/public/kids/tickets/${ticket.id}/refund`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ amountMinor, method, reason: refundReason }) }), lang === 'ar' ? 'تم حفظ الاسترداد وسجل المراجعة.' : 'Refund and audit record saved.');
    if (saved) setRefundTarget(null);
  };

  const setSiblingCount = (value: string) => {
    const count = Math.max(0, Math.min(20, Number(value) || 0)); setSiblings(value);
    setSiblingNames((previous) => Array.from({ length: count }, (_, index) => previous[index] || '')); setQuote(null);
  };
  const ticketNumber = (ticket: any) => ticket.dailyNumber ?? ticket.ticketNumber ?? ticket.code;
  // Ticket numbers are displayed bare ("#30"), so searching "12" should find
  // ticket 12 instead of every ticket whose phone happens to contain "12".
  const buildMatcher = (value: string) => {
    const query = value.trim().toLocaleLowerCase();
    if (!query) return () => true;
    const digits = query.replace(/\D/g, '');
    const numeric = /^\d+$/.test(query) ? Number(query) : null;
    return (ticket: any) => {
      const textMatch = [ticket.childName, ticket.parentName, ticket.parentPhone, ticket.dailyNumber, ticket.ticketNumber, ticket.code, ticket.invoiceNumber, ticket.childAge, ...(ticket.siblingNames || [])]
        .some((field) => String(field ?? '').toLocaleLowerCase().includes(query));
      if (textMatch) return true;
      if (digits.length >= 3 && String(ticket.parentPhone ?? '').replace(/\D/g, '').includes(digits)) return true;
      return numeric !== null && [ticket.dailyNumber, ticket.ticketNumber, ticket.code].some((field) => Number(field) === numeric);
    };
  };
  const matchingActive = useMemo(() => {
    const matches = buildMatcher(sessionSearch);
    return [...active]
      .filter(matches)
      .sort((a: any, b: any) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  }, [active, sessionSearch]);
  const remainingMs = (ticket: any) => new Date(ticket.expectedEndAt).getTime() - now;
  const clockTime = (value: string | Date | null | undefined) => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en', { hour: '2-digit', minute: '2-digit', numberingSystem: 'latn' });
  };
  const progressPercent = (ticket: any) => {
    const durationMs = Number(ticket.durationMinutes) * 60_000;
    const elapsedMs = now - new Date(ticket.startedAt).getTime();
    return durationMs > 0 && Number.isFinite(elapsedMs) ? Math.min(100, Math.max(0, (elapsedMs / durationMs) * 100)) : 0;
  };
  const statusTextFor = (ticket: any) => {
    const remaining = remainingMs(ticket);
    if (remaining <= 0) {
      const graceLeft = Math.max(0, graceMinutes * 60_000 - Math.abs(remaining));
      return graceLeft > 0 ? `${lang === 'ar' ? 'مهلة السماح' : 'Free grace'} · ${countdownText(graceLeft)}` : `${lang === 'ar' ? 'وقت إضافي' : 'Overtime'} · ${countdownText(Math.abs(remaining) - graceMinutes * 60_000)}`;
    }
    return countdownText(remaining);
  };
  const ticketTone = (ticket: any) => {
    const remaining = remainingMs(ticket);
    if (remaining <= 0) return 'expired';
    if (remaining > 30 * 60_000) return 'safe';
    if (remaining >= 5 * 60_000) return 'warning';
    return 'critical';
  };
  const messageLink = (ticket: any, body: string) => `https://wa.me/${waNumber(ticket.parentPhone || '')}?text=${encodeURIComponent(body)}`;
  const guardianName = (ticket: any) => ticket.parentName || (lang === 'ar' ? 'ولي الأمر' : 'Guardian');
  const printTicket = (ticket: any) => {
    const markup = kidsReceiptMarkup(ticket, lang, receiptPaper);
    if (!openReceiptPrint(markup, lang === 'ar' ? 'تذكرة PLAYPAUSE للأطفال' : 'PLAYPAUSE Kids Area ticket')) notify(lang === 'ar' ? 'يرجى السماح بفتح نافذة الطباعة.' : 'Allow the ticket print window to open, then try again.', 'warning');
  };
  const openTicketDetails = (ticket: any) => {
    setSelectedTicket(ticket);
    setTicketNotes(String(ticket.notes || ''));
  };
  const saveTicketNotes = async () => {
    if (!selectedTicket) return;
    const saved = await apiAction(() => api(`/api/public/kids/tickets/${selectedTicket.id}/notes`, {
      method: 'PATCH',
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: JSON.stringify({ notes: ticketNotes }),
    }), lang === 'ar' ? 'تم حفظ ملاحظات التذكرة.' : 'Ticket notes saved.');
    if (saved) {
      setSelectedTicket({ ...selectedTicket, notes: ticketNotes });
      await refresh();
    }
  };

  const renderTicket = (ticket: any, interactiveSummary = true) => {
    const remaining = remainingMs(ticket); const phoneNumber = String(ticket.parentPhone || ''); const number = ticketNumber(ticket);
    const collectionMessage = lang === 'ar' ? `مرحباً ${guardianName(ticket)}، نرجو الحضور لاستلام ${ticket.childName} من PLAYPAUSE.` : `Hello ${guardianName(ticket)}, please come to collect ${ticket.childName} from PLAYPAUSE.`;
    const timeMessage = lang === 'ar' ? `مرحباً ${guardianName(ticket)}، يتبقى لـ ${ticket.childName} ${statusTextFor(ticket)} في PLAYPAUSE.` : `Hello ${guardianName(ticket)}, ${ticket.childName} has ${statusTextFor(ticket)} remaining at PLAYPAUSE.`;
    const freeGraceLeft = Math.max(0, graceMinutes * 60_000 - Math.max(0, -remaining));
    const tone = ticketTone(ticket);
    return <article key={ticket.id} className={`ticket-item ticket-${tone}`}>
      <div className={`ticket-summary${interactiveSummary ? ' ticket-summary-open' : ''}`} role={interactiveSummary ? 'button' : undefined} tabIndex={interactiveSummary ? 0 : undefined} aria-label={interactiveSummary ? `${lang === 'ar' ? 'فتح تذكرة' : 'Open ticket'} ${ticket.childName} #${number}` : undefined} onClick={interactiveSummary ? () => setReceiptTarget(ticket) : undefined} onKeyDown={interactiveSummary ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setReceiptTarget(ticket); } } : undefined}>
        <div className="ticket-avatar"><Baby size={20}/></div>
        <div className="ticket-main"><div className="ticket-title"><strong>{ticket.childName}</strong><Badge kind="info">#{number}</Badge>{ticket.siblingNames?.length > 0 && <Badge kind="neutral">+{ticket.siblingNames.length}</Badge>}</div>
          <span>{guardianName(ticket)} {phoneNumber ? `· ${phoneNumber}` : ''}</span>
          {ticket.siblingNames?.length > 0 && <small>{lang === 'ar' ? 'الأشقاء' : 'Siblings'}: {ticket.siblingNames.join('، ')}</small>}
          {ticket.childAge != null && <small>{lang === 'ar' ? 'العمر' : 'Age'}: {ticket.childAge}</small>}
          <small>{text('expectedEnd')}: {formatDate(ticket.expectedEndAt, lang)} · {ticket.durationMinutes} {text('minute')}</small>
        </div>
        <div className="ticket-status-clock"><Clock3 size={16}/><strong>{statusTextFor(ticket)}</strong><small>{ticket.overtimeBilledIntervals ? `${lang === 'ar' ? 'فترات إضافية مسجلة' : 'overtime intervals billed'}: ${ticket.overtimeBilledIntervals}` : tone === 'expired' ? `${lang === 'ar' ? 'المهلة المجانية' : 'Free grace'}: ${countdownText(freeGraceLeft)}` : (lang === 'ar' ? 'الوقت المتبقي' : 'Remaining time')}</small></div>
        <div className="ticket-money"><strong>{fmt(ticket.totalMinor)}</strong><small>{text('paid')}: {fmt(ticket.paidMinor)} · {text('due')}: {fmt(Math.max(0, ticket.totalMinor - ticket.paidMinor))}</small></div>
      </div>
      <div className="ticket-controls">
        <Button kind="quiet" disabled={busy} onClick={() => setReceiptTarget(ticket)}><Printer size={15}/>{lang === 'ar' ? 'معاينة التذكرة' : 'Ticket receipt'}</Button>
        <div className="extend-control"><Select aria-label={text('extend')} value={extendBy[ticket.id] || '30'} onChange={(event) => setExtendBy((previous) => ({ ...previous, [ticket.id]: event.target.value }))}>{durationOptions.slice(0, 48).map((minutes) => <option key={minutes} value={minutes}>{durationLabel(minutes, lang)}</option>)}</Select><Button kind="secondary" disabled={busy} onClick={() => void extend(ticket)}>{text('extend')}</Button></div>
        <Button kind="success" disabled={busy} onClick={() => setCheckoutTarget(ticket)}>{text('checkout')}</Button>
        {user.role === 'management' && ticket.paidMinor > 0 && <Button kind="danger" disabled={busy} onClick={() => openRefund(ticket)}>{text('refund')}</Button>}
        {phoneNumber && <a className="ticket-contact-action" href={`tel:${phoneNumber}`} aria-label={lang === 'ar' ? 'اتصال بولي الأمر' : 'Call guardian'}><Phone size={15}/>{lang === 'ar' ? 'اتصال' : 'Call'}</a>}
        {phoneNumber && <a className="ticket-contact-action whatsapp-action" href={messageLink(ticket, collectionMessage)} target="_blank" rel="noreferrer" aria-label={lang === 'ar' ? 'طلب الحضور للاستلام عبر واتساب' : 'Request pickup on WhatsApp'}><MessageCircle size={15}/>{lang === 'ar' ? 'طلب الاستلام' : 'Request pickup'}</a>}
        {phoneNumber && <a className="ticket-contact-action whatsapp-action" href={messageLink(ticket, timeMessage)} target="_blank" rel="noreferrer" aria-label={lang === 'ar' ? 'إرسال الوقت المتبقي عبر واتساب' : 'Send remaining time on WhatsApp'}><MessageCircle size={15}/>{lang === 'ar' ? 'الوقت المتبقي' : 'Remaining time'}</a>}
        {phoneNumber && <details className="ticket-custom-message"><summary>{lang === 'ar' ? 'رسالة مخصصة' : 'Custom message'}</summary><Input aria-label={lang === 'ar' ? 'نص مخصص' : 'Custom text'} value={customMessage[ticket.id] || ''} onChange={(event) => setCustomMessage((previous) => ({ ...previous, [ticket.id]: event.target.value }))} maxLength={500}/><a className="ticket-contact-action whatsapp-action" href={messageLink(ticket, customMessage[ticket.id] || '')} target="_blank" rel="noreferrer" aria-disabled={!(customMessage[ticket.id] || '').trim()} onClick={(event) => { if (!(customMessage[ticket.id] || '').trim()) event.preventDefault(); }}>{lang === 'ar' ? 'فتح واتساب' : 'Open WhatsApp'}</a></details>}
      </div>
    </article>;
  };

  const recent = (data.tickets || [])
    .filter((ticket: any) => ticket.status !== 'active')
    .sort((a: any, b: any) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());
  const matchingRecent = recent.filter((ticket: any) => !search.trim() || [ticket.childName, ticket.parentName, ticket.parentPhone, ticket.dailyNumber, ticket.ticketNumber, ticket.code, ticket.invoiceNumber, ...(ticket.siblingNames || [])].some((value: any) => String(value || '').toLowerCase().includes(search.trim().toLowerCase()))).slice(0, 100);
  const activePaid = active.reduce((sum: number, ticket: any) => sum + Number(ticket.paidMinor || 0), 0);
  const activeDue = active.reduce((sum: number, ticket: any) => sum + Math.max(0, Number(ticket.totalMinor || 0) - Number(ticket.paidMinor || 0)), 0);
  const activeExpected = active.reduce((sum: number, ticket: any) => sum + Number(ticket.totalMinor || 0), 0);
  const approaching = active.filter((ticket: any) => {
    const remaining = new Date(ticket.expectedEndAt).getTime() - now;
    return remaining > 0 && remaining <= 30 * 60_000;
  }).length;
  const timelineStart = Math.floor((now - 2 * 60 * 60_000) / (30 * 60_000)) * (30 * 60_000);
  const timelineEnd = Math.max(
    timelineStart + 8 * 60 * 60_000,
    ...active.map((ticket: any) => new Date(ticket.expectedEndAt).getTime() + 60 * 60_000),
  );
  const timelineWidth = timelineEnd - timelineStart;
  useEffect(() => {
    const node = timelineScrollRef.current;
    if (!node || now < timelineStart) return;
    node.scrollLeft = Math.max(0, ((now - timelineStart) / timelineWidth) * node.scrollWidth - node.clientWidth * 0.42);
  }, [timelineStart, timelineWidth]);
  const timelineTicks = Array.from({ length: Math.floor(timelineWidth / (30 * 60_000)) + 1 }, (_, index) => timelineStart + index * 30 * 60_000);
  const timelinePosition = (value: string | number) => `${Math.max(0, Math.min(100, ((new Date(value).getTime() - timelineStart) / timelineWidth) * 100))}%`;

  // Escape closes the top-most modal; previously only the details modal
  // responded, leaving checkout/refund/receipt dialogs keyboard-trapped.
  useEffect(() => {
    if (!selectedTicket && !checkoutTarget && !refundTarget && !receiptTarget) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (receiptTarget) setReceiptTarget(null);
      else if (refundTarget) setRefundTarget(null);
      else if (checkoutTarget) setCheckoutTarget(null);
      else setSelectedTicket(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [checkoutTarget, receiptTarget, refundTarget, selectedTicket]);

  return <div className="view-stack">
    <PageHeader title={text('kids')} subtitle={lang === 'ar' ? 'كل الأسعار والدفع يؤكدها الخادم؛ يحتفظ السجل التاريخي بسعره الأصلي.' : 'The server calculates every price; historical tickets retain their original snapshots.'} action={<Badge kind={active.length ? 'success' : 'neutral'}>{active.length} {lang === 'ar' ? 'تذكرة نشطة' : 'active tickets'}</Badge>}/>
    {!data.bootstrap?.pricing && <Alert kind="warning">{lang === 'ar' ? 'يجب على المدير إعداد السعر الأول قبل استقبال التذاكر.' : 'A manager must configure the first interval rate before tickets can be sold.'}</Alert>}
    <div className="kids-booking-layout">
    <Card className="form-card"><SectionTitle>{text('newTicket')}</SectionTitle><form className="form-grid" onSubmit={createTicket}>
        <Field label={text('child')}><Input value={childName} onChange={(event) => setChildName(event.target.value)} required maxLength={191} autoComplete="off"/></Field>
        <Field label={lang === 'ar' ? 'العمر (اختياري)' : 'Age (optional)'}><Input type="number" min="0" max="120" step="1" inputMode="numeric" value={childAge} onChange={(event) => setChildAge(event.target.value)}/></Field>
        <Field label={text('parent')}><Input value={parentName} onChange={(event) => setParentName(event.target.value)} maxLength={191} autoComplete="name"/></Field>
        <Field label={text('phone')}><Input value={phone} onChange={(event) => setPhone(event.target.value)} type="tel" maxLength={40} autoComplete="tel"/></Field>
        <Field label={text('customer')}><Select value={customerId} onChange={(event) => { setCustomerId(event.target.value); setMembershipId(''); }}><option value="">{lang === 'ar' ? 'بدون ربط بملف عميل' : 'No customer linked'}</option>{customers.map((customer: any) => <option key={customer.id} value={customer.id}>{customer.name}{customer.phone ? ` · ${customer.phone}` : ''}</option>)}</Select></Field>
        {data.memberships?.enabled && <Field label={text('membership')}><Select value={membershipId} onChange={(event) => setMembershipId(event.target.value)}><option value="">{lang === 'ar' ? 'بدون عضوية' : 'No membership'}</option>{members.filter((member: any) => member.status === 'active' && (!customerId || member.customerId === customerId)).map((member: any) => <option key={member.id} value={member.id}>{member.customerName} · {member.planName}</option>)}</Select></Field>}
        <Field label={text('duration')}><Select value={duration} onChange={(event) => { setDuration(event.target.value); setQuote(null); }} required>{durationOptions.map((minutes) => <option key={minutes} value={minutes}>{durationLabel(minutes, lang)}</option>)}</Select></Field>
        <Field label={text('siblings')}><Input type="number" min="0" max="20" step="1" value={siblings} onChange={(event) => setSiblingCount(event.target.value)}/></Field>
        <Field label={lang === 'ar' ? 'عدد المرافقين' : 'Companion count'}><Input type="number" min="0" max="20" step="1" value={companions} onChange={(event) => { setCompanions(event.target.value); setQuote(null); }}/></Field>
        {siblingNames.map((name, index) => <Field key={index} label={`${lang === 'ar' ? 'اسم الشقيق' : 'Sibling name'} ${index + 1}`}><Input value={name} onChange={(event) => setSiblingNames((previous) => previous.map((old, item) => item === index ? event.target.value : old))} maxLength={191} required/></Field>)}
        <Field label={text('advance')}><Input type="number" min="0" step="0.01" inputMode="decimal" value={advance} onChange={(event) => setAdvance(event.target.value)}/></Field>
        <Field label={text('paymentMethod')}><Select value={method} onChange={(event) => setMethod(event.target.value)}>{methods.map((value) => <option key={value} value={value}>{text(value)}</option>)}</Select></Field>
        <div className="form-actions"><Button kind="secondary" type="button" onClick={() => void preview()} loading={busy}>{text('previewPrice')}</Button><Button type="submit" loading={busy} disabled={!data.bootstrap?.pricing}>{text('newTicket')}</Button></div>
      </form>
      {quoteError && <Alert kind="error">{quoteError}</Alert>}
      {quote && <div className="quote-panel"><div><span>{text('quote')}</span><strong>{fmt(quote.totalMinor)}</strong></div><p>{lang === 'ar' ? `السعر قبل الخصم ${fmt(quote.baseMinor)} · الخصم ${fmt(quote.discountMinor)} · الأطفال ${quote.headCount}` : `Base ${fmt(quote.baseMinor)} · discount ${fmt(quote.discountMinor)} · ${quote.headCount} child(ren)`}</p>{quote.applied?.length > 0 && <ul>{quote.applied.map((item: any) => <li key={item.id}>{item.id === 'sibling-discount' ? (lang === 'ar' ? 'خصم الأشقاء' : 'Sibling discount') : item.name}: −{fmt(item.discountMinor)}</li>)}</ul>}{quote.companionChargeMinor > 0 && <p>{lang === 'ar' ? 'رسوم المرافقين الإضافيين' : 'Additional companion charge'}: {fmt(quote.companionChargeMinor)}</p>}{quote.vatEnabled && <p>{lang === 'ar' ? 'ضريبة القيمة المضافة' : 'VAT'} ({quote.vatPercent}%): {fmt(quote.vatMinor)}</p>}<small>{lang === 'ar' ? 'معاينة مباشرة؛ السعر النهائي يحسبه الخادم عند التسجيل.' : 'Live preview. The server recalculates the final price on save.'}</small></div>}
      <small className="subtle-note">{lang === 'ar' ? `الأسعار والفترات تُحتسب على الخادم. كل مرافق ضمن أول ${pricing.companionFreeCount ?? 1} مجاني؛ تُطبق سياسة الشقيق والعضوية الحالية.` : `The server calculates charges. The first ${pricing.companionFreeCount ?? 1} companion(s) are free; sibling and membership policies apply.`}</small>
    </Card>
    <Card className="kids-live-insights"><SectionTitle>{lang === 'ar' ? 'معاينة التذكرة والجلسات' : 'Ticket preview & live sessions'}</SectionTitle>
      <div className="booking-ticket-preview">
        <div className="booking-preview-brand">PLAYPAUSE <span>{lang === 'ar' ? 'منطقة الأطفال' : 'Kids Area'}</span></div>
        <strong>{childName || (lang === 'ar' ? 'اسم الطفل' : 'Child name')}</strong>
        <small>{childAge ? `${lang === 'ar' ? 'العمر' : 'Age'}: ${childAge}` : (lang === 'ar' ? 'العمر اختياري' : 'Age optional')}</small>
        <div><span>{lang === 'ar' ? 'ولي الأمر' : 'Guardian'}: {parentName || '—'}</span><span>{lang === 'ar' ? 'الهاتف' : 'Phone'}: {phone || '—'}</span></div>
        <div><span>{lang === 'ar' ? 'المدة' : 'Duration'}: {durationLabel(Number(duration), lang)}</span><span>{lang === 'ar' ? 'المرافقون' : 'Companions'}: {companions}</span></div>
        {quote && <b>{lang === 'ar' ? 'السعر المحسوب' : 'Calculated price'}: {fmt(quote.totalMinor)}</b>}
      </div>
      <div className="session-insights">
        <div className="session-insight"><small>{lang === 'ar' ? 'الأطفال داخل المنطقة' : 'Children inside'}</small><strong>{active.length}</strong></div>
        <div className="session-insight"><small>{lang === 'ar' ? 'تقترب من الانتهاء' : 'Approaching expiration'}</small><strong>{approaching}</strong></div>
        <div className="session-insight session-insight-overdue"><small>{lang === 'ar' ? 'تجاوزت الوقت' : 'Expired / overtime'}</small><strong>{overdue.length}</strong></div>
        <div className="session-insight"><small>{lang === 'ar' ? 'الإيراد المتوقع' : 'Expected revenue'}</small><strong>{fmt(activeExpected)}</strong></div>
        <div className="session-insight"><small>{lang === 'ar' ? 'المقبوض في الجلسات' : 'Collected in sessions'}</small><strong>{fmt(activePaid)}</strong></div>
        <div className="session-insight"><small>{lang === 'ar' ? 'المتبقي للتحصيل' : 'Outstanding balance'}</small><strong>{fmt(activeDue)}</strong></div>
      </div>
    </Card>
    </div>
    <Card className="kids-timeline-card">
      <SectionTitle extra={<div className="timeline-legend"><span className="timeline-legend-item timeline-legend-safe">{lang === 'ar' ? 'نشطة' : 'Active'}</span><span className="timeline-legend-item timeline-legend-warning">{lang === 'ar' ? 'تقترب' : 'Near expiry'}</span><span className="timeline-legend-item timeline-legend-expired">{lang === 'ar' ? 'إضافي' : 'Overtime'}</span></div>}>{lang === 'ar' ? 'الجدول الزمني المباشر' : 'Live session timeline'}</SectionTitle>
      <p className="subtle-note">{lang === 'ar' ? 'اضغط على أي جلسة لفتح تفاصيل التذكرة. يعتمد الجدول على أوقات الدخول والانتهاء المحفوظة فعلياً.' : 'Click any session to open its ticket details. The timeline uses the saved check-in and expected departure timestamps.'}</p>
      {active.length === 0 ? <EmptyState title={lang === 'ar' ? 'لا توجد جلسات لعرضها' : 'No sessions to plot'} /> : <div className="kids-timeline-scroll" ref={timelineScrollRef}>
        <div className="kids-timeline" style={{ minWidth: `${Math.max(760, timelineTicks.length * 92)}px` }}>
          <div className="timeline-axis">{timelineTicks.map((tick) => <span key={tick} style={{ left: timelinePosition(tick) }}>{new Date(tick).toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en', { hour: '2-digit', minute: '2-digit', numberingSystem: 'latn' })}</span>)}</div>
          <div className="timeline-grid">{timelineTicks.map((tick) => <i key={tick} style={{ left: timelinePosition(tick) }} />)}</div>
          <div className="timeline-now" style={{ left: timelinePosition(now) }}><span>{lang === 'ar' ? 'الآن' : 'Now'}</span></div>
          <div className="timeline-lanes">{active.map((ticket: any, index: number) => { const tone = ticketTone(ticket); const start = new Date(ticket.startedAt).getTime(); const end = new Date(ticket.expectedEndAt).getTime(); return <button type="button" key={ticket.id} className={`timeline-session timeline-session-${tone}`} style={{ left: timelinePosition(start), width: `${Math.max(5, ((end - start) / timelineWidth) * 100)}%`, top: `${index * 54 + 8}px` }} onClick={() => openTicketDetails(ticket)} title={`${ticket.childName} · ${clockTime(ticket.startedAt)}–${clockTime(ticket.expectedEndAt)}`}><strong>{ticket.childName}</strong><small>#{ticketNumber(ticket)} · {statusTextFor(ticket)}</small></button>; })}</div>
        </div>
      </div>}
    </Card>
    <Card className="ticket-list-card current-sessions-card">
      <SectionTitle extra={<Button kind="quiet" onClick={() => void refresh()}>{text('refresh')}</Button>}>{lang === 'ar' ? 'الجلسات الحالية' : 'Current sessions'}</SectionTitle>
      <label className="session-search"><Search size={17}/><span className="sr-only">{lang === 'ar' ? 'ابحث برقم التذكرة أو اسم الطفل أو ولي الأمر أو الهاتف' : 'Search by ticket number, child, parent, or mobile number'}</span><Input value={sessionSearch} onChange={(event) => setSessionSearch(event.target.value)} placeholder={lang === 'ar' ? 'ابحث برقم التذكرة أو الطفل أو ولي الأمر أو الهاتف' : 'Search ticket number, child, parent, or mobile'} maxLength={191}/></label>
      {matchingActive.length === 0 ? <EmptyState title={active.length ? (lang === 'ar' ? 'لا توجد جلسات مطابقة' : 'No matching sessions') : (lang === 'ar' ? 'لا توجد جلسات حالية' : 'No current sessions')}/> : <div className="session-table">
        <div className="session-table-header" aria-hidden="true"><span>{lang === 'ar' ? 'الطفل / التذكرة' : 'Child / ticket'}</span><span>{lang === 'ar' ? 'ولي الأمر' : 'Parent'}</span><span>{lang === 'ar' ? 'الهاتف' : 'Mobile'}</span><span>{lang === 'ar' ? 'الوقت' : 'Time progress'}</span><span>{lang === 'ar' ? 'المدفوع / المتبقي' : 'Paid / due'}</span><span>{lang === 'ar' ? 'الدخول / الانتهاء' : 'Entry / finish'}</span></div>
        {matchingActive.map((ticket: any) => {
          const tone = ticketTone(ticket);
          const progress = progressPercent(ticket);
          return <button type="button" key={ticket.id} className={`session-row session-row-${tone}`} onClick={() => openTicketDetails(ticket)} aria-label={`${lang === 'ar' ? 'تفاصيل جلسة' : 'Session details'}: ${ticket.childName}, #${ticketNumber(ticket)}`}>
            <span className="session-person" data-label={lang === 'ar' ? 'الطفل / التذكرة' : 'Child / ticket'}><strong>{ticket.childName}</strong><small>#{ticketNumber(ticket)}</small></span>
            <span data-label={lang === 'ar' ? 'ولي الأمر' : 'Parent'}>{guardianName(ticket)}</span>
            <span className="session-phone" data-label={lang === 'ar' ? 'الهاتف' : 'Mobile'}>{ticket.parentPhone || '—'}</span>
            <span className={`session-time session-progress-${tone}`} data-label={lang === 'ar' ? 'الوقت' : 'Time progress'}><strong>{statusTextFor(ticket)}</strong><span className="session-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}><span style={{ width: `${progress}%` }}/></span></span>
            <span className="session-money" data-label={lang === 'ar' ? 'المدفوع / المتبقي' : 'Paid / due'}><strong>{fmt(ticket.paidMinor)}</strong><small>{lang === 'ar' ? 'متبقي' : 'Due'}: {fmt(Math.max(0, ticket.totalMinor - ticket.paidMinor))}</small></span>
            <span className="session-entry" data-label={lang === 'ar' ? 'الدخول / الانتهاء' : 'Entry / finish'}><strong>{clockTime(ticket.startedAt)}</strong><small>{clockTime(ticket.expectedEndAt)}</small></span>
          </button>;
        })}
      </div>}
      <small className="subtle-note">{lang === 'ar' ? `مهلة مجانية ${graceMinutes} دقيقة بعد نهاية الحجز؛ بعدها تُسجل رسوم نصف ساعة بحسب إعدادات السعر المجمدة في التذكرة.` : `${graceMinutes} free grace minutes after scheduled end; then half-hour overtime is recorded from the ticket’s frozen pricing snapshot.`}</small>
    </Card>
    <Card className="compact-table">
      <SectionTitle>{lang === 'ar' ? 'السجلات السابقة' : 'Historical tickets'}</SectionTitle>
      <Field label={lang === 'ar' ? 'بحث في السجلات السابقة بالاسم أو الهاتف أو رقم التذكرة' : 'Search history by child, guardian, phone or ticket number'}><Input value={search} onChange={(event) => setSearch(event.target.value)} maxLength={191}/></Field>
      {matchingRecent.length === 0 ? <EmptyState title={text('noData')}/> : <TableWrap><thead><tr><th>{text('ticketCode')}</th><th>{text('child')}</th><th>{text('status')}</th><th>{text('total')}</th><th>{lang === 'ar' ? 'ولي الأمر / الهاتف' : 'Guardian / phone'}</th><th>{lang === 'ar' ? 'تاريخ البداية' : 'Started'}</th><th>{lang === 'ar' ? 'الإيصال' : 'Receipt'}</th></tr></thead><tbody>{matchingRecent.map((ticket: any) => <tr key={ticket.id}><td>#{ticketNumber(ticket)}</td><td>{ticket.childName}</td><td><Badge kind={ticket.status === 'checked_out' ? 'success' : 'neutral'}>{ticket.status}</Badge></td><td>{formatMoney(ticket.totalMinor, ticket.currency, lang)}</td><td>{ticket.parentName || '—'} {ticket.parentPhone ? `· ${ticket.parentPhone}` : ''}</td><td>{formatDate(ticket.startedAt, lang)}</td><td><Button kind="quiet" onClick={() => setReceiptTarget(ticket)} aria-label={lang === 'ar' ? 'معاينة أو إعادة طباعة التذكرة' : 'Preview or reprint ticket'}><Printer size={15}/></Button></td></tr>)}</tbody></TableWrap>}
    </Card>

    {selectedTicket && <div className="modal-backdrop session-detail-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) setSelectedTicket(null); }}><section className="modal-card session-detail-modal" role="dialog" aria-modal="true" aria-labelledby="kids-session-title"><header className="session-detail-header"><div><SectionTitle>{lang === 'ar' ? 'تفاصيل الحجز' : 'Reservation details'}</SectionTitle><h2 id="kids-session-title">{selectedTicket.childName} · #{ticketNumber(selectedTicket)}</h2></div><button type="button" className="session-modal-close" aria-label={lang === 'ar' ? 'إغلاق' : 'Close'} onClick={() => setSelectedTicket(null)}><X size={18}/></button></header>{renderTicket(selectedTicket, false)}
      <div className="ticket-notes-panel"><Field label={lang === 'ar' ? 'ملاحظات التذكرة أو الطفل' : 'Ticket / child notes'}><Input value={ticketNotes} onChange={(event) => setTicketNotes(event.target.value)} maxLength={2000} placeholder={lang === 'ar' ? 'أدخل ملاحظات قابلة للحفظ…' : 'Enter durable notes…'}/></Field><Button kind="secondary" loading={busy} onClick={() => void saveTicketNotes()}>{text('save')}</Button></div>
    </section></div>}
    {checkoutTarget && <div className="modal-backdrop" role="presentation"><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="kids-checkout-title"><SectionTitle>{lang === 'ar' ? 'تأكيد إنهاء التذكرة' : 'Confirm ticket checkout'}</SectionTitle><h2 id="kids-checkout-title">{checkoutTarget.childName} · #{ticketNumber(checkoutTarget)}</h2><p>{text('due')}: <strong>{fmt(Math.max(0, checkoutTarget.totalMinor - checkoutTarget.paidMinor))}</strong></p><Field label={text('paymentMethod')}><Select value={method} onChange={(event) => setMethod(event.target.value)}>{methods.map((value) => <option key={value} value={value}>{text(value)}</option>)}</Select></Field><div className="form-actions"><Button kind="secondary" type="button" onClick={() => setCheckoutTarget(null)}>{text('cancel')}</Button><Button kind="success" loading={busy} onClick={() => void checkout()}>{text('checkout')}</Button></div></section></div>}
    {refundTarget && <div className="modal-backdrop" role="presentation"><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="kids-refund-title"><SectionTitle>{text('refund')}</SectionTitle><h2 id="kids-refund-title">{refundTarget.childName} · #{ticketNumber(refundTarget)}</h2><form className="stack" onSubmit={(event) => void refund(event)}><Field label={lang === 'ar' ? 'قيمة الاسترداد' : 'Refund amount'}><Input type="number" min="0.01" max={moneyMajorString(refundTarget.paidMinor, refundTarget.currency)} step="0.01" value={refundAmount} onChange={(event) => setRefundAmount(event.target.value)} required/></Field><Field label={text('reason')}><Input value={refundReason} onChange={(event) => setRefundReason(event.target.value)} maxLength={500} required/></Field><Field label={text('paymentMethod')}><Select value={method} onChange={(event) => setMethod(event.target.value)}>{methods.map((value) => <option key={value} value={value}>{text(value)}</option>)}</Select></Field><div className="form-actions"><Button type="button" kind="secondary" onClick={() => setRefundTarget(null)}>{text('cancel')}</Button><Button type="submit" kind="danger" loading={busy}>{text('refund')}</Button></div></form></section></div>}
    {receiptTarget && <div className="modal-backdrop" role="presentation"><section className="modal-card receipt-modal" role="dialog" aria-modal="true" aria-labelledby="kids-receipt-title"><SectionTitle>{lang === 'ar' ? 'معاينة تذكرة منطقة الأطفال' : 'Kids Area ticket preview'}</SectionTitle><h2 id="kids-receipt-title">#{ticketNumber(receiptTarget)} · {receiptTarget.childName}</h2><Field label={lang === 'ar' ? 'مقاس الورق' : 'Paper size'}><Select value={receiptPaper} onChange={(event) => setReceiptPaper(event.target.value as ReceiptPaper)}><option value="a4">A4</option><option value="roll">{lang === 'ar' ? 'رول حراري 71.7 × 217 مم' : '71.7 × 217 mm receipt roll'}</option></Select></Field><div className="receipt-preview-stage" dangerouslySetInnerHTML={{ __html: kidsReceiptMarkup(receiptTarget, lang, receiptPaper) }}/><div className="form-actions"><Button kind="secondary" onClick={() => setReceiptTarget(null)}>{text('cancel')}</Button><Button onClick={() => printTicket(receiptTarget)}><Printer size={15}/>{lang === 'ar' ? 'طباعة / حفظ PDF' : 'Print / Save as PDF'}</Button></div></section></div>}
  </div>;
}
