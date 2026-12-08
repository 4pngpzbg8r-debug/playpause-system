import { formatMoney } from './api.js';

export type ReceiptLanguage = 'ar' | 'en';
export type ReceiptPaper = 'a4' | 'roll';

const escapeHtml = (value: unknown) => String(value ?? '—').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!);

function dateText(value: unknown, lang: ReceiptLanguage, time = false) {
  const date = value instanceof Date ? value : new Date(String(value || ''));
  if (!Number.isFinite(date.getTime())) return '—';
  const locale = lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB-u-nu-latn';
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'Africa/Cairo',
    numberingSystem: 'latn',
    ...(time
      ? { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' as const }
      : { year: 'numeric', month: '2-digit', day: '2-digit' }),
  }).format(date);
}

function durationText(value: unknown, lang: ReceiptLanguage) {
  const minutes = Number(value);
  if (!Number.isSafeInteger(minutes) || minutes < 0) return '—';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (lang === 'ar') return [hours ? `${hours} س` : '', rest ? `${rest} د` : ''].filter(Boolean).join(' ') || '0 د';
  return [hours ? `${hours} hr` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ') || '0 min';
}

function detail(label: string, value: unknown) {
  return `<div class="receipt-row"><span class="receipt-label">${escapeHtml(label)}</span><strong class="receipt-value">${escapeHtml(value)}</strong></div>`;
}

function kidsTicketStub(snapshot: any, lang: ReceiptLanguage, ticketNumber: string, title: string) {
  const siblingNames = Array.isArray(snapshot.siblingNames) ? snapshot.siblingNames : [];
  const childNames = [snapshot.childName, ...siblingNames].filter(Boolean).join(lang === 'ar' ? '، ' : ', ');
  const childrenCount = 1 + (siblingNames.length || Number(snapshot.siblings || 0));
  const currency = String(snapshot.currency || 'EGP');
  const totalMinor = Number(snapshot.totalMinor || 0);
  const paidMinor = Number(snapshot.paidMinor || 0);
  const dueMinor = Number(snapshot.amountDueMinor ?? Math.max(0, totalMinor - paidMinor));
  const overtimeCharges = Array.isArray(snapshot.overtimeCharges) ? snapshot.overtimeCharges : [];
  const overtimeMinor = overtimeCharges.reduce((total: number, charge: any) => total + Math.max(0, Number(charge.amountMinor || 0)), 0);
  const overtimeIntervals = overtimeCharges.reduce((total: number, charge: any) => total + Math.max(0, Number(charge.intervals || 0)), 0);
  const rows = [
    detail(lang === 'ar' ? 'التاريخ:' : 'Date:', dateText(snapshot.businessDate || snapshot.startedAt, lang)),
    detail(lang === 'ar' ? 'وقت الدخول:' : 'Entry time:', dateText(snapshot.startedAt, lang, true)),
    detail(lang === 'ar' ? 'وقت الخروج:' : 'Exit time:', dateText(snapshot.expectedEndAt, lang, true)),
    detail(lang === 'ar' ? 'مدة التذكرة:' : 'Duration:', durationText(snapshot.durationMinutes, lang)),
    detail(lang === 'ar' ? 'سعر التذكرة:' : 'Ticket price:', formatMoney(totalMinor, currency, lang)),
    ...(overtimeIntervals > 0 ? [detail(lang === 'ar' ? `رسوم الوقت الإضافي (${overtimeIntervals} × 30 دقيقة):` : `Overtime (${overtimeIntervals} × 30 min):`, formatMoney(overtimeMinor, currency, lang))] : []),
    detail(lang === 'ar' ? 'عدد الأطفال:' : 'Children:', childrenCount),
    detail(lang === 'ar' ? 'اسم الطفل:' : 'Child name(s):', childNames),
    ...(snapshot.childAge != null ? [detail(lang === 'ar' ? 'العمر:' : 'Age:', snapshot.childAge)] : []),
    detail(lang === 'ar' ? 'ولي الأمر:' : 'Guardian:', snapshot.parentName || '—'),
    detail(lang === 'ar' ? 'رقم الهاتف:' : 'Phone:', snapshot.parentPhone || '—'),
    detail(lang === 'ar' ? 'المدفوع / المستحق:' : 'Paid / due:', `${formatMoney(paidMinor, currency, lang)} / ${formatMoney(dueMinor, currency, lang)}`),
  ].join('');
  return `<section class="ticket-stub" aria-label="${escapeHtml(title)}"><header class="ticket-brand"><img src="/assets/playpause-mark.png" alt="PLAYPAUSE"><div class="ticket-wordmark">PLAYPAUSE</div><div class="ticket-submark">T I C K E T</div></header><div class="ticket-fields">${rows}</div><aside class="ticket-number"><strong>${escapeHtml(ticketNumber)}</strong><span>${lang === 'ar' ? 'رقم التذكرة' : 'TICKET NUMBER'}</span></aside></section>`;
}

export function kidsReceiptMarkup(ticket: any, lang: ReceiptLanguage, paper: ReceiptPaper = 'a4') {
  const snapshot = ticket?.receiptSnapshot || ticket || {};
  const ticketNumber = String(snapshot.ticketNumber ?? snapshot.dailyNumber ?? ticket?.ticketNumber ?? ticket?.dailyNumber ?? ticket?.code ?? '—');
  const graceMinutes = Number(
    snapshot.overtimeGraceMinutes
      ?? ticket?.pricingSnapshot?.pricingConfig?.overtimeGraceMinutes
      ?? ticket?.pricingSnapshot?.overtimeGraceMinutes
      ?? 15,
  );
  const terms = lang === 'ar'
    ? [
      `بعد انتهاء التذكرة، يتم منح ${graceMinutes} دقيقة كفترة سماح لمغادرة الطفل، وبعدها يضيف النظام تلقائياً تكلفة نصف ساعة إضافية على الفاتورة.`,
      'لا يسمح بخروج أي طفل من البوابة أو عودته إليها إلا بحضور واستلام ولي الأمر شخصياً.',
      'يرجى الاحتفاظ بالسوار والإيصال حتى الخروج النهائي.',
    ]
    : [
      `A ${graceMinutes}-minute grace period is provided after the scheduled ticket end for collecting the child. After that, a half-hour charge is added according to the published pricing policy.`,
      'Children may not leave or re-enter through the gate unless personally accompanied and collected by their guardian.',
      'Please keep the wristband and receipt until final exit.',
    ];
  const footer = lang === 'ar'
    ? 'هدفنا أن الأولاد يلعبوا بأمان والأهالي يرتاحوا شوية .. وعشان كده سميناها: PLAYPAUSE.'
    : 'Our aim is for children to play safely while parents relax — that is why we are called PLAYPAUSE.';
  const stubTitle = lang === 'ar' ? 'تذكرة منطقة الأطفال' : 'Kids Area ticket';
  return `<article class="receipt-sheet kids-receipt" data-paper="${paper}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">${kidsTicketStub(snapshot, lang, ticketNumber, stubTitle)}${kidsTicketStub(snapshot, lang, ticketNumber, stubTitle)}<section class="ticket-terms"><h2>${lang === 'ar' ? 'الشروط والأحكام:' : 'Terms & Conditions'}</h2><ul>${terms.map((term) => `<li>${escapeHtml(term)}</li>`).join('')}</ul><p>${escapeHtml(footer)}</p></section></article>`;
}

function cafeItemLine(item: any, lang: ReceiptLanguage, currency: string) {
  const name = (lang === 'ar' ? item.nameAr : item.name) || item.name || item.nameAr || '—';
  const quantity = Number(item.quantity || 0);
  const priceMinor = Number(item.lineTotalMinor ?? item.lineMinor ?? Number(item.unitPriceMinor ?? item.unitMinor ?? 0) * quantity);
  const modifiers = Array.isArray(item.modifiers)
    ? item.modifiers.map((modifier: any) => modifier.name || modifier).join(' · ')
    : '';
  return `<div class="cafe-receipt-line"><span>${escapeHtml(name)} × ${escapeHtml(quantity)}</span><strong>${escapeHtml(formatMoney(priceMinor, currency, lang))}</strong>${modifiers ? `<small>${escapeHtml(modifiers)}</small>` : ''}${item.variant ? `<small>${escapeHtml(item.variant)}</small>` : ''}${Array.isArray(item.addons) && item.addons.length ? `<small>${escapeHtml(item.addons.join(', '))}</small>` : ''}${item.notes ? `<small>${escapeHtml(item.notes)}</small>` : ''}</div>`;
}

export function cafeReceiptMarkup(snapshot: any, lang: ReceiptLanguage, paper: ReceiptPaper = 'a4') {
  const receipt = snapshot?.receiptSnapshot || snapshot || {};
  const currency = String(receipt.currency || 'EGP');
  const items = Array.isArray(receipt.items) ? receipt.items : [];
  const payments = Array.isArray(receipt.payments) ? receipt.payments : [];
  const serviceMinor = Number(receipt.serviceMinor || 0);
  const taxMinor = Number(receipt.taxMinor || 0);
  const discountMinor = Number(receipt.discountMinor || 0);
  const title = lang === 'ar' ? 'فاتورة كافيه PLAYPAUSE' : 'PLAYPAUSE Café receipt';
  const paymentText = payments.length
    ? payments.map((payment: any) => `${payment.method || '—'} · ${formatMoney(Number(payment.amountMinor || 0), String(payment.currency || currency), lang)}`).join(' / ')
    : receipt.paymentMethod || '—';
  const metaRows = [
    detail(lang === 'ar' ? 'التاريخ:' : 'Date:', dateText(receipt.settledAt || receipt.issuedAt || receipt.createdAt, lang, true)),
    detail(lang === 'ar' ? 'رقم الفاتورة:' : 'Invoice:', receipt.invoiceNumber || '—'),
    detail(lang === 'ar' ? 'الموظف:' : 'Cashier:', receipt.cashierName || '—'),
    detail(lang === 'ar' ? 'الطاولة:' : 'Table:', receipt.tableLabel || receipt.stationLabel || '—'),
    ...(receipt.shiftId ? [detail(lang === 'ar' ? 'الوردية:' : 'Shift:', receipt.shiftId)] : []),
  ].join('');
  const subtotal = formatMoney(Number(receipt.subtotalMinor || 0), currency, lang);
  const discount = formatMoney(discountMinor, currency, lang);
  const total = formatMoney(Number(receipt.totalMinor || 0), currency, lang);
  const paid = formatMoney(Number(receipt.paidMinor || 0), currency, lang);
  const due = formatMoney(Number(receipt.dueMinor || 0), currency, lang);
  const previewBanner = receipt.status === 'preview'
    ? `<p class="receipt-preview-banner">${lang === 'ar' ? 'معاينة فقط — لم تتم تسوية الفاتورة' : 'PREVIEW ONLY — INVOICE NOT SETTLED'}</p>`
    : '';
  return `<article class="receipt-sheet cafe-receipt" data-paper="${paper}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">${previewBanner}<header class="cafe-receipt-brand"><img src="/assets/playpause-mark.png" alt="PLAYPAUSE"><h1>${title}</h1></header><section class="cafe-receipt-meta">${metaRows}</section><div class="cafe-receipt-items">${items.map((item: any) => cafeItemLine(item, lang, currency)).join('')}</div><section class="cafe-receipt-totals">${detail(lang === 'ar' ? 'الإجمالي قبل الخصم:' : 'Subtotal:', subtotal)}${discountMinor ? detail(lang === 'ar' ? 'الخصم:' : 'Discount:', `−${discount}`) : ''}${receipt.serviceEnabled || serviceMinor ? detail(lang === 'ar' ? `رسوم الخدمة (${receipt.serviceRatePercent ?? 0}٪):` : `Service charge (${receipt.serviceRatePercent ?? 0}%):`, formatMoney(serviceMinor, currency, lang)) : ''}${receipt.vatEnabled || taxMinor ? detail(lang === 'ar' ? `ضريبة القيمة المضافة (${receipt.vatRatePercent ?? 0}٪):` : `VAT (${receipt.vatRatePercent ?? 0}%):`, formatMoney(taxMinor, currency, lang)) : ''}<div class="cafe-grand-total"><span>${lang === 'ar' ? 'الإجمالي النهائي:' : 'Grand total:'}</span><strong>${total}</strong></div>${detail(lang === 'ar' ? 'المدفوع:' : 'Paid:', paid)}${detail(lang === 'ar' ? 'المتبقي:' : 'Due:', due)}${detail(lang === 'ar' ? 'طريقة الدفع:' : 'Payment method:', paymentText)}</section><footer class="cafe-receipt-footer">${lang === 'ar' ? 'شكراً لزيارتكم PLAYPAUSE' : 'Thank you for visiting PLAYPAUSE'}</footer></article>`;
}

export function openReceiptPrint(markup: string, title: string, existingWindow?: Window | null) {
  const popup = existingWindow === undefined ? window.open('', '_blank', 'width=520,height=820') : existingWindow;
  if (!popup || popup.closed) return false;
  const cssUrl = new URL('/assets/receipt-print.css', window.location.href).href;
  popup.document.open();
  popup.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="${escapeHtml(cssUrl)}"></head><body class="receipt-print-page">${markup}</body></html>`);
  popup.document.close();
  try { popup.opener = null; } catch { /* some browser policies make this read-only */ }

  let printScheduled = false;
  const printWhenReady = () => {
    if (printScheduled) return;
    printScheduled = true;
    const images = Array.from(popup.document.images);
    Promise.all(images.map((image) => image.complete
      ? Promise.resolve()
      : new Promise<void>((resolve) => { image.onload = () => resolve(); image.onerror = () => resolve(); })))
      .then(() => window.setTimeout(() => {
        try { popup.focus(); popup.print(); } catch { /* the opened preview remains printable by the user */ }
      }, 120));
  };
  const stylesheet = popup.document.querySelector('link[rel="stylesheet"]');
  if (stylesheet && !(stylesheet as HTMLLinkElement).sheet) {
    stylesheet.addEventListener('load', printWhenReady, { once: true });
    stylesheet.addEventListener('error', printWhenReady, { once: true });
    window.setTimeout(printWhenReady, 2500);
  } else printWhenReady();
  return true;
}
