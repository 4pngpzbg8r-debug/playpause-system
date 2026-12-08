import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ChefHat, CircleCheck, Download, Plus, Printer, ReceiptText, RefreshCw, Search, Send, Table2, WalletCards, X } from 'lucide-react';
import { api, formatMoney, idempotencyKey, moneyMajorString, moneyMinor } from './api.js';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, SectionTitle, Textarea, formatDate } from './components.js';
import type { ViewProps } from './types.js';
import { cafeReceiptMarkup, openReceiptPrint, type ReceiptPaper } from './receiptTemplates.js';

type CartLine = { menuItemId: string; quantity: number; variant: string | null; addons: string[]; notes: string };
const activeStates = ['open', 'sent', 'preparing', 'ready', 'served'];
const methods = ['cash', 'instapay', 'card', 'other'];
const txt = (lang: string, en: string, ar: string) => lang === 'ar' ? ar : en;
function printInvoice(snapshot: any, lang: string, paper: ReceiptPaper = 'a4', target?: Window | null) {
  const receiptLang = lang === 'ar' ? 'ar' : 'en';
  return openReceiptPrint(cafeReceiptMarkup(snapshot, receiptLang, paper), receiptLang === 'ar' ? 'فاتورة كافيه PLAYPAUSE' : 'PLAYPAUSE Café receipt', target);
}

function receiptPreview(order: any, cashierName: string) {
  if (order?.receiptSnapshot) return order.receiptSnapshot;
  if (order?.schemaVersion && order?.orderId) return order;
  return {
    ...order,
    status: 'preview',
    invoiceNumber: order.invoiceNumber || `PREVIEW-${String(order.id || '').slice(0, 8).toUpperCase()}`,
    orderId: order.id,
    cashierName,
    tableLabel: order.stationLabel,
    serviceEnabled: order.serviceChargeEnabled,
    serviceRatePercent: order.serviceChargePercent,
    serviceMinor: order.serviceChargeMinor,
    vatEnabled: order.vatEnabled,
    vatRatePercent: order.vatPercent,
    taxMinor: order.vatMinor,
    items: order.items || [],
    payments: order.payments || [],
  };
}

export function CafeView({ user, data, lang, text, refresh, notify, mode }: ViewProps & { mode: 'cafe' | 'kitchen' }) {
  const available = useMemo(() => (data.menu?.items || []).filter((item: any) => item.active), [data.menu?.items]);
  const [tables, setTables] = useState<any[]>([]); const [orders, setOrders] = useState<any[]>(data.orders || []);
  const [cart, setCart] = useState<CartLine[]>([]); const [itemId, setItemId] = useState(''); const [variant, setVariant] = useState(''); const [addons, setAddons] = useState<string[]>([]);
  const [quantity, setQuantity] = useState('1'); const [notes, setNotes] = useState(''); const [selectedTableId, setSelectedTableId] = useState(''); const [selectedTableOrder, setSelectedTableOrder] = useState<any>(null);
  const [payOrder, setPayOrder] = useState<any>(null); const [payAmount, setPayAmount] = useState(''); const [payMethod, setPayMethod] = useState('cash'); const [receiptPreviewOrder, setReceiptPreviewOrder] = useState<any>(null); const [receiptPaper, setReceiptPaper] = useState<ReceiptPaper>('a4');
  const [refundOrder, setRefundOrder] = useState<any>(null); const [refundAmount, setRefundAmount] = useState(''); const [refundReason, setRefundReason] = useState(''); const [refundMethod, setRefundMethod] = useState('cash');
  const [cancelOrder, setCancelOrder] = useState<any>(null); const [newTableLabel, setNewTableLabel] = useState(''); const [tableNames, setTableNames] = useState<Record<number, string>>({});
  const [menuSearch, setMenuSearch] = useState(''); const [category, setCategory] = useState('all'); const [orderSearch, setOrderSearch] = useState(''); const [showHistory, setShowHistory] = useState(false); const [busy, setBusy] = useState(false); const [loadError, setLoadError] = useState('');
  const selectedShift = data.shifts.find((shift: any) => shift.area === 'cafe' && shift.status === 'open');
  const selectedItem = available.find((item: any) => item.id === itemId);
  const currency = selectedShift?.currency || selectedItem?.currency || data.menu?.items?.[0]?.currency || 'EGP';
  const fmt = (amount: number, code = currency) => formatMoney(Number(amount), code, lang);
  const filteredMenu = useMemo(() => available.filter((item: any) => (category === 'all' || item.categoryId === category) && `${item.name} ${item.nameAr || ''} ${item.description || ''}`.toLocaleLowerCase().includes(menuSearch.toLocaleLowerCase())), [available, category, menuSearch]);
  const activeOrderList = orders.filter((order: any) => activeStates.includes(order.status));
  const historyOrderList = orders.filter((order: any) => !activeStates.includes(order.status));
  const orderList = mode === 'kitchen' ? activeOrderList : showHistory ? historyOrderList : activeOrderList;
  const filteredOrders = orderList.filter((order: any) => `${order.id} ${order.stationLabel || ''} ${order.invoiceNumber || ''} ${order.status}`.toLocaleLowerCase().includes(orderSearch.toLocaleLowerCase()));
  const selectedTable = tables.find((table) => String(table.id) === selectedTableId);
  const selectedExistingOrder = selectedTableOrder && selectedTableOrder.tableId === Number(selectedTableId) && activeStates.includes(selectedTableOrder.status) ? selectedTableOrder : null;
  const canEditTables = user.role === 'management';

  const load = async () => {
    try {
      const orderResult = await api<any>('/api/public/cafe/orders');
      setOrders(orderResult.orders || []);
      if (mode === 'cafe') {
        const tableResult = await api<any>('/api/public/cafe/tables'); const nextTables = tableResult.tables || [];
        setTables(nextTables);
        setSelectedTableId((current) => current || String(nextTables.find((table: any) => table.active && table.status === 'free')?.id || nextTables.find((table: any) => table.active)?.id || ''));
      }
      setLoadError('');
    } catch (error: any) { setLoadError(error.message || txt(lang, 'Could not refresh Café data.', 'تعذر تحديث بيانات المقهى.')); }
  };
  useEffect(() => { void load(); }, [mode]);
  useEffect(() => {
    const table = tables.find((entry) => String(entry.id) === selectedTableId);
    const activeId = table?.activeOrderId;
    if (!activeId) { setSelectedTableOrder(null); return; }
    const found = orders.find((order: any) => order.id === activeId);
    if (found) { setSelectedTableOrder(found); return; }
    let cancelled = false;
    api<any>(`/api/public/cafe/orders/${activeId}`).then((result) => { if (!cancelled) setSelectedTableOrder(result.order); }).catch((error: any) => { if (!cancelled) notify(error.message || txt(lang, 'Could not open the active table order.', 'تعذر فتح طلب الطاولة النشط.'), 'error'); });
    return () => { cancelled = true; };
  }, [selectedTableId, tables, orders]);

  const run = async (fn: () => Promise<any>, success: string) => {
    setBusy(true);
    try { const result = await fn(); notify(success, 'success'); await refresh(); await load(); return result; }
    catch (error: any) { notify(error.message || txt(lang, 'The server did not confirm this operation.', 'لم يؤكد الخادم حفظ العملية.'), 'error'); return null; }
    finally { setBusy(false); }
  };

  const addLine = (event?: FormEvent) => {
    event?.preventDefault();
    if (!selectedItem) return notify(txt(lang, 'Choose an active menu item.', 'اختر منتجاً نشطاً من القائمة.'), 'error');
    if (selectedItem.variants?.length && !variant) return notify(`${text('variant')}: ${txt(lang, 'selection required', 'الاختيار مطلوب')}`, 'error');
    const count = Number(quantity); if (!Number.isInteger(count) || count < 1 || count > 30) return notify(txt(lang, 'Quantity must be from 1 to 30.', 'يجب أن تكون الكمية من 1 إلى 30.'), 'error');
    if (cart.length >= 40) return notify(txt(lang, 'An order may contain no more than 40 item lines.', 'لا يمكن أن يتجاوز الطلب 40 بنداً.'), 'error');
    setCart((previous) => [...previous, { menuItemId: selectedItem.id, quantity: count, variant: variant || null, addons: [...addons], notes: notes.trim() }]);
    setItemId(''); setVariant(''); setAddons([]); setQuantity('1'); setNotes('');
  };
  const submitCart = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedShift) return notify(txt(lang, 'Open the Café shift before creating an order.', 'افتح وردية المقهى قبل إنشاء الطلب.'), 'error');
    if (!cart.length) return notify(txt(lang, 'Add at least one item.', 'أضف منتجاً واحداً على الأقل.'), 'error');
    if (selectedExistingOrder) {
      if (!['open', 'sent', 'preparing'].includes(selectedExistingOrder.status)) return notify(txt(lang, 'This table order is already locked for kitchen service; open a separate order after settlement.', 'تم إرسال طلب الطاولة للمطبخ ولا يمكن تعديله؛ يمكن إنشاء طلب جديد بعد التسوية.'), 'error');
      const saved = await run(() => api(`/api/public/cafe/orders/${selectedExistingOrder.id}/items`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ items: cart.map(({ notes: itemNotes, ...line }) => ({ ...line, notes: itemNotes || null })), version: selectedExistingOrder.version }) }), txt(lang, 'Items added to the existing table order.', 'تمت إضافة البنود إلى طلب الطاولة الحالي.'));
      if (saved) setCart([]);
      return;
    }
    const saved = await run(() => api('/api/public/cafe/orders', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ items: cart.map(({ notes: itemNotes, ...line }) => ({ ...line, notes: itemNotes || null })), tableId: selectedTable?.active ? selectedTable.id : null, stationLabel: selectedTable ? selectedTable.label : 'Takeaway' }) }), txt(lang, 'Order saved by the server.', 'تم حفظ الطلب على الخادم.'));
    if (saved) setCart([]);
  };
  const setOrderStatus = (order: any, status: string) => {
    if (status === 'cancelled') { setCancelOrder(order); return; }
    void run(() => api(`/api/public/cafe/orders/${order.id}/status`, { method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ status, version: order.version }) }), txt(lang, 'Order status updated.', 'تم تحديث حالة الطلب.'));
  };
  const openPayment = (order: any) => { setPayOrder(order); setPayAmount(moneyMajorString(order.dueMinor, order.currency)); setPayMethod('cash'); };
  const pay = async (choice: 'print' | 'complete' | 'partial') => {
    if (!payOrder) return;
    let amountMinor: number;
    try { amountMinor = moneyMinor(payAmount || '0', payOrder.currency); } catch (error: any) { return notify(error.message, 'error'); }
    if (amountMinor <= 0 || amountMinor > payOrder.dueMinor) return notify(txt(lang, 'Payment must be positive and cannot exceed the outstanding amount.', 'يجب أن يكون الدفع موجباً ولا يتجاوز المبلغ المتبقي.'), 'error');
    const isFull = amountMinor === payOrder.dueMinor;
    if (choice === 'partial' && isFull) return notify(txt(lang, 'Use the invoice completion option for a full payment.', 'استخدم خيار إتمام الفاتورة للدفع الكامل.'), 'error');
    if (choice !== 'partial' && !isFull) return notify(txt(lang, 'The amount must cover the remaining balance to complete this invoice.', 'يجب أن يغطي المبلغ كامل الرصيد المتبقي لإتمام الفاتورة.'), 'error');
    let printTarget: Window | null = null;
    if (choice === 'print') {
      printTarget = window.open('', '_blank', 'popup,width=460,height=840');
      if (!printTarget) return notify(txt(lang, 'The browser blocked the print window. Choose Complete Without Printing, then reprint the saved invoice.', 'حظر المتصفح نافذة الطباعة. اختر الإتمام دون طباعة ثم أعد طباعة الفاتورة المحفوظة.'), 'warning');
    }
    const orderId = payOrder.id;
    const result = await run(() => api<any>(`/api/public/cafe/orders/${orderId}/payments`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ amountMinor, method: payMethod }) }), txt(lang, 'Payment saved by the server.', 'تم حفظ الدفع على الخادم.'));
    if (!result) { printTarget?.close(); return; }
    setPayOrder(null);
    if (choice === 'print') {
      if (!printTarget || !result.order?.receiptSnapshot) { printTarget?.close(); notify(txt(lang, 'Payment completed, but no saved receipt snapshot was returned. Reopen the invoice history before printing.', 'اكتمل الدفع، لكن لم يتم إرجاع نسخة الإيصال المحفوظة. أعد فتح سجل الفواتير قبل الطباعة.'), 'warning'); return; }
      const printed = printInvoice(result.order.receiptSnapshot, lang, receiptPaper, printTarget);
      if (!printed) notify(txt(lang, 'Payment completed; the saved receipt is available for reprinting.', 'اكتمل الدفع؛ الإيصال المحفوظ متاح لإعادة الطباعة.'), 'warning');
    }
  };
  const openRefund = (order: any) => { setRefundOrder(order); setRefundAmount(moneyMajorString(order.paidMinor, order.currency)); setRefundReason(''); setRefundMethod('cash'); };
  const refund = async (event: FormEvent) => {
    event.preventDefault(); if (!refundOrder) return;
    let amountMinor: number; try { amountMinor = moneyMinor(refundAmount, refundOrder.currency); } catch (error: any) { return notify(error.message, 'error'); }
    if (amountMinor <= 0 || amountMinor > refundOrder.paidMinor || refundReason.trim().length < 2) return notify(txt(lang, 'Enter a valid refund amount and a clear reason.', 'أدخل مبلغ استرداد صحيحاً وسبباً واضحاً.'), 'error');
    const result = await run(() => api(`/api/public/cafe/orders/${refundOrder.id}/refunds`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ amountMinor, method: refundMethod, reason: refundReason.trim() }) }), txt(lang, 'Refund recorded.', 'تم تسجيل الاسترداد.'));
    if (result) setRefundOrder(null);
  };
  const confirmCancel = async () => {
    if (!cancelOrder) return;
    const result = await run(() => api(`/api/public/cafe/orders/${cancelOrder.id}/status`, { method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ status: 'cancelled', version: cancelOrder.version }) }), txt(lang, 'Order cancelled.', 'تم إلغاء الطلب.'));
    if (result) setCancelOrder(null);
  };
  const addTable = async (event: FormEvent) => {
    event.preventDefault(); const label = newTableLabel.trim(); if (!label) return;
    const result = await run(() => api('/api/public/cafe/tables', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ label }) }), txt(lang, 'Café table added.', 'تمت إضافة طاولة للمقهى.'));
    if (result) { setNewTableLabel(''); if (result.table?.id) setSelectedTableId(String(result.table.id)); }
  };
  const updateTable = async (table: any, active: boolean = table.active) => {
    const label = (tableNames[table.id] ?? table.label).trim(); if (!label) return notify(txt(lang, 'Table label is required.', 'اسم الطاولة مطلوب.'), 'error');
    await run(() => api(`/api/public/cafe/tables/${table.id}`, { method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ label, active, expectedVersion: table.version }) }), txt(lang, 'Table configuration saved.', 'تم حفظ إعدادات الطاولة.'));
  };
  const nextStatus: Record<string, string> = { open: 'sent', sent: 'preparing', preparing: 'ready', ready: 'served' };
  const statusLabel = (status: string) => ({ open: text('open'), sent: text('sent'), preparing: text('preparing'), ready: text('ready'), served: text('served'), paid: text('paidStatus'), cancelled: text('cancelled'), refunded: text('refund') } as Record<string, string>)[status] || status;
  const lineEstimate = (line: CartLine) => {
    const menuItem = available.find((item: any) => item.id === line.menuItemId); if (!menuItem) return 0;
    const variantCost = menuItem.variants?.find((entry: any) => entry.name === line.variant)?.priceMinor || 0;
    const addonCost = line.addons.reduce((sum, name) => sum + Number(menuItem.addons?.find((entry: any) => entry.name === name)?.priceMinor || 0), 0);
    return (Number(menuItem.priceMinor) + Number(variantCost) + addonCost) * line.quantity;
  };

  return <div className="view-stack cafe-workspace">
    <PageHeader title={mode === 'kitchen' ? text('kitchen') : text('cafe')} subtitle={txt(lang, 'Table sessions, menu prices and settlement are saved by the central PLAYPAUSE server.', 'تُحفظ الطاولات وأسعار القائمة والتسوية عبر خادم PLAYPAUSE المركزي.')} action={selectedShift ? <Badge kind="success">{txt(lang, 'Shift open', 'الوردية مفتوحة')} · {selectedShift.currency}</Badge> : <Badge kind="warning">{txt(lang, 'Shift closed', 'الوردية مغلقة')}</Badge>}/>
    {!selectedShift && <Alert kind="warning">{txt(lang, 'An open Café shift is required to create orders or accept payment.', 'يلزم فتح وردية المقهى لإنشاء الطلبات أو تحصيل المدفوعات.')}</Alert>}
    {loadError && <Alert kind="warning">{loadError}</Alert>}
    {mode === 'cafe' && <>
      <Card className="table-selector-card"><SectionTitle extra={<div className="table-counters"><Badge kind="info">{tables.filter((table) => table.active).length} {txt(lang, 'active', 'نشط')}</Badge><Badge kind="warning">{tables.filter((table) => table.active && table.status === 'occupied').length} {txt(lang, 'occupied', 'مشغول')}</Badge><Badge kind="success">{tables.filter((table) => table.active && table.status === 'free').length} {txt(lang, 'free', 'متاح')}</Badge></div>}><Table2 size={17}/>{txt(lang, 'Choose a café table', 'اختر طاولة المقهى')}</SectionTitle>
        <div className="cafe-table-grid">{tables.map((table: any) => <button type="button" key={table.id} disabled={!table.active} onClick={() => setSelectedTableId(String(table.id))} aria-pressed={selectedTableId === String(table.id)} className={`cafe-table-tile ${table.status === 'occupied' ? 'occupied' : 'free'} ${selectedTableId === String(table.id) ? 'selected' : ''} ${!table.active ? 'inactive' : ''}`}><b>{/^\d+$/.test(table.label) ? `T${table.label}` : table.label}</b><span>{table.status === 'occupied' ? txt(lang, 'Occupied', 'مشغولة') : table.active ? txt(lang, 'Free', 'متاحة') : txt(lang, 'Inactive', 'غير نشطة')}</span>{table.activeOrderId && <small>{txt(lang, 'Due', 'متبقي')}: {fmt(table.orderDueMinor || 0, table.currency || currency)}</small>}</button>)}</div>
        {selectedTable && <div className="selected-table-strip"><strong>{txt(lang, 'Selected table', 'الطاولة المحددة')}: {/^\d+$/.test(selectedTable.label) ? `T${selectedTable.label}` : selectedTable.label}</strong>{selectedExistingOrder ? <Badge kind={selectedExistingOrder.dueMinor > 0 ? 'warning' : 'success'}>{txt(lang, 'Existing order reopened', 'تم فتح الطلب الحالي')} · {statusLabel(selectedExistingOrder.status)}</Badge> : <Badge kind="success">{txt(lang, 'Ready for a new order', 'جاهزة لطلب جديد')}</Badge>}</div>}
        {canEditTables && <div className="table-config"><SectionTitle>{txt(lang, 'Table layout and configuration', 'إعداد الطاولات')}</SectionTitle><div className="table-config-list">{tables.map((table: any) => <div className="table-config-row" key={table.id}><Field label={`${txt(lang, 'Table', 'طاولة')} ${table.label}`}><Input value={tableNames[table.id] ?? table.label} onChange={(event) => setTableNames((current) => ({ ...current, [table.id]: event.target.value }))} maxLength={48}/></Field><div className="table-config-actions"><Button kind="secondary" disabled={busy || (tableNames[table.id] ?? table.label).trim() === table.label} onClick={() => void updateTable(table, table.active)}>{txt(lang, 'Save label', 'حفظ الاسم')}</Button><Button kind={table.active ? 'quiet' : 'secondary'} disabled={busy || (table.active && table.status === 'occupied')} onClick={() => void updateTable(table, !table.active)}>{table.active ? txt(lang, 'Disable', 'تعطيل') : txt(lang, 'Enable', 'تفعيل')}</Button></div></div>)}</div><form className="add-table-form" onSubmit={(event) => void addTable(event)}><Field label={txt(lang, 'Add table (17+)', 'إضافة طاولة (17+)')}><Input value={newTableLabel} onChange={(event) => setNewTableLabel(event.target.value)} maxLength={48} placeholder={`${txt(lang, 'e.g.', 'مثال')}: ${tables.length + 1}`} required/></Field><Button type="submit" disabled={busy}><Plus size={15}/>{txt(lang, 'Add table', 'إضافة طاولة')}</Button></form></div>}
      </Card>

      <div className="cafe-pos-layout">
        <Card className="menu-quick-card"><SectionTitle extra={<Badge kind="info">{filteredMenu.length} {txt(lang, 'items', 'منتج')}</Badge>}>{text('menu')}</SectionTitle><div className="menu-tools"><Field label={txt(lang, 'Search menu', 'بحث في القائمة')}><Input value={menuSearch} onChange={(event) => setMenuSearch(event.target.value)} placeholder={txt(lang, 'Search products', 'البحث عن منتج')}/></Field><div className="menu-category-tabs"><button type="button" className={category === 'all' ? 'active' : ''} onClick={() => setCategory('all')}>{txt(lang, 'All', 'الكل')}</button>{(data.menu?.categories || []).map((cat: any) => <button type="button" key={cat.id} className={category === cat.id ? 'active' : ''} onClick={() => setCategory(cat.id)}>{cat.nameAr || cat.name}</button>)}</div></div>
          {filteredMenu.length === 0 ? <EmptyState title={txt(lang, 'No matching menu items', 'لا توجد منتجات مطابقة')} detail={txt(lang, 'A manager can add products or import a reviewed menu PDF.', 'يمكن للمدير إضافة المنتجات أو استيراد قائمة PDF بعد مراجعتها.')}/> : <div className="cafe-menu-grid">{filteredMenu.map((product: any) => <button type="button" key={product.id} className={`cafe-menu-product ${itemId === product.id ? 'selected' : ''}`} onClick={() => { setItemId(product.id); setVariant(''); setAddons([]); }}><span className="menu-product-image">{product.imageUrl ? <img src={product.imageUrl} alt="" loading="lazy"/> : <span className="menu-product-placeholder">{product.nameAr?.[0] || product.name?.[0] || 'P'}</span>}</span><span className="menu-product-copy"><b>{product.nameAr || product.name}</b><small>{product.nameAr && product.name !== product.nameAr ? product.name : ''}</small><strong>{fmt(product.priceMinor, product.currency)}</strong><small>{product.active ? txt(lang, 'Available', 'متاح') : txt(lang, 'Unavailable', 'غير متاح')}</small></span></button>)}</div>}
        </Card>

        <Card className="form-card cafe-cart-panel"><SectionTitle>{selectedExistingOrder ? txt(lang, 'Add to existing table order', 'إضافة إلى طلب الطاولة الحالي') : txt(lang, 'New table order', 'طلب طاولة جديد')}{selectedExistingOrder && <Badge kind="warning">{selectedExistingOrder.stationLabel}</Badge>}</SectionTitle>
          {selectedExistingOrder && <Alert kind="info">{txt(lang, 'This occupied table reopens the same order. A second active session will not be created.', 'تعيد هذه الطاولة المشغولة فتح الطلب نفسه، ولن يُنشأ طلب نشط ثانٍ.')}</Alert>}
          <form className="stack" onSubmit={(event) => void submitCart(event)}>
            {selectedItem ? <><div className="selected-product"><b>{selectedItem.nameAr || selectedItem.name}</b>{selectedItem.nameAr && selectedItem.name !== selectedItem.nameAr && <small>{selectedItem.name}</small>}<strong>{fmt(selectedItem.priceMinor, selectedItem.currency)}</strong></div>
              {selectedItem.variants?.length > 0 && <Field label={text('variant')}><Select value={variant} onChange={(event) => setVariant(event.target.value)} required><option value="">{txt(lang, 'Select a required size', 'اختر الحجم المطلوب')}</option>{selectedItem.variants.map((choice: any) => <option key={choice.name} value={choice.name}>{choice.name} + {fmt(choice.priceMinor, selectedItem.currency)}</option>)}</Select></Field>}
              {selectedItem.addons?.length > 0 && <Field label={text('addons')}><div className="check-list">{selectedItem.addons.map((choice: any) => <label key={choice.name} className="check-option"><input type="checkbox" checked={addons.includes(choice.name)} onChange={(event) => setAddons((current) => event.target.checked ? [...current, choice.name] : current.filter((name) => name !== choice.name))}/><span>{choice.name} + {fmt(choice.priceMinor, selectedItem.currency)}</span></label>)}</div></Field>}
              <div className="form-grid"><Field label={text('quantity')}><Input type="number" min="1" max="30" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)}/></Field><Field label={text('notes')}><Input value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500}/></Field></div>
              <Button kind="secondary" type="button" onClick={() => addLine()}><Plus size={15}/>{txt(lang, 'Add item to cart', 'إضافة إلى السلة')}</Button>
            </> : <EmptyState title={txt(lang, 'Select a menu item', 'اختر منتجاً من القائمة')} detail={txt(lang, 'Menu item prices and options are validated by the server.', 'يتحقق الخادم من أسعار المنتجات وخياراتها.')}/>}
            {cart.length > 0 && <div className="cart-preview"><SectionTitle>{txt(lang, 'Unsubmitted items', 'بنود غير محفوظة')}</SectionTitle>{cart.map((line, index) => { const product = available.find((entry: any) => entry.id === line.menuItemId); return <div key={`${line.menuItemId}-${index}`} className="cart-line"><span>{line.quantity}× {product?.nameAr || product?.name}{line.variant ? ` · ${line.variant}` : ''}{line.addons.length ? ` · ${line.addons.join(', ')}` : ''}{line.notes ? <small>{line.notes}</small> : null}</span><b>{fmt(lineEstimate(line), product?.currency || currency)}</b><button type="button" className="text-button danger-text" onClick={() => setCart((current) => current.filter((_, i) => i !== index))}>{text('remove') || '×'}</button></div>; })}<div className="cart-total"><span>{txt(lang, 'Estimated subtotal', 'المجموع الفرعي التقديري')}</span><b>{fmt(cart.reduce((sum, line) => sum + lineEstimate(line), 0))}</b></div><small className="subtle-note">{txt(lang, 'The backend confirms the final amount and historical price snapshot.', 'يؤكد الخادم المبلغ النهائي ونسخة الأسعار التاريخية.')}</small></div>}
            <Button type="submit" disabled={!selectedShift || !cart.length || busy}>{selectedExistingOrder ? txt(lang, 'Add to existing order', 'إضافة للطلب الحالي') : txt(lang, 'Send order to kitchen', 'إرسال الطلب للمطبخ')}</Button>
          </form>
        </Card>
      </div>
    </>}

    {mode === 'kitchen' && <Card className="kitchen-board"><SectionTitle extra={<Button kind="quiet" onClick={() => void load()}><RefreshCw size={15}/>{text('refresh')}</Button>}>{txt(lang, 'Kitchen board', 'لوحة المطبخ')}</SectionTitle>{activeOrderList.length === 0 ? <EmptyState title={text('noData')} detail={txt(lang, 'New table orders from all authorized devices appear here.', 'ستظهر هنا طلبات الطاولات الجديدة من جميع الأجهزة المصرح بها.')}/> : <div className="order-board">{activeOrderList.map((order: any) => <OrderCard key={order.id} order={order} fmt={fmt} lang={lang} text={text} statusLabel={statusLabel} busy={busy} onStatus={setOrderStatus} onPay={openPayment} onRefund={openRefund} onPrint={(snapshot) => setReceiptPreviewOrder(snapshot)} canRefund={user.role === 'management'} onCancel={(orderToCancel) => setCancelOrder(orderToCancel)}/>)}</div>}</Card>}

    {mode === 'cafe' && <Card className="orders-panel"><SectionTitle extra={<div className="inline-actions"><Button kind={showHistory ? 'secondary' : 'quiet'} onClick={() => setShowHistory(false)}>{txt(lang, 'Active orders', 'الطلبات النشطة')}</Button><Button kind={showHistory ? 'quiet' : 'secondary'} onClick={() => setShowHistory(true)}>{txt(lang, 'Invoice history', 'سجل الفواتير')}</Button><Button kind="quiet" onClick={() => void load()}><RefreshCw size={15}/>{text('refresh')}</Button></div>}>{showHistory ? txt(lang, 'Receipts and settled orders', 'الإيصالات والطلبات المسواة') : txt(lang, 'Current orders', 'الطلبات الحالية')}</SectionTitle>
      <Field label={txt(lang, 'Search order, table or invoice', 'البحث عن طلب أو طاولة أو فاتورة')}><Input value={orderSearch} onChange={(event) => setOrderSearch(event.target.value)} placeholder={txt(lang, 'Search ID, table, invoice or status', 'ابحث بالرمز أو الطاولة أو الفاتورة أو الحالة')}/></Field>
      {filteredOrders.length === 0 ? <EmptyState title={text('noData')} detail={showHistory ? txt(lang, 'Settled invoices appear here for reprint.', 'تظهر الفواتير المسواة هنا لإعادة الطباعة.') : txt(lang, 'Choose a table and create the first order.', 'اختر طاولة وأنشئ أول طلب.')}/> : <div className="order-list">{filteredOrders.map((order: any) => <OrderCard key={order.id} order={order} fmt={fmt} lang={lang} text={text} statusLabel={statusLabel} busy={busy} onStatus={setOrderStatus} onPay={openPayment} onRefund={openRefund} onPrint={(snapshot) => setReceiptPreviewOrder(snapshot)} canRefund={user.role === 'management'} onCancel={(orderToCancel) => setCancelOrder(orderToCancel)}/>)}</div>}
    </Card>}

    {payOrder && <div className="modal-backdrop"><section className="modal-card settlement-modal" role="dialog" aria-modal="true" aria-labelledby="settlement-title"><div className="modal-heading"><h2 id="settlement-title">{txt(lang, 'Invoice preview and settlement', 'معاينة الفاتورة والتسوية')}</h2><Button kind="quiet" aria-label={txt(lang, 'Cancel / Go back', 'إلغاء / رجوع')} onClick={() => setPayOrder(null)}><X size={17}/></Button></div>
      <div className="invoice-preview"><div className="receipt-brand">PLAYPAUSE</div><small>{txt(lang, 'Café · Invoice preview', 'المقهى · معاينة الفاتورة')}</small><div className="receipt-preview-meta"><span>{txt(lang, 'Table', 'الطاولة')}: {payOrder.stationLabel || '—'}</span><span>#{String(payOrder.id).slice(0, 12)}</span></div>{payOrder.items.map((line: any) => <div className="receipt-preview-line" key={line.id}><span>{line.quantity}× {line.name}{line.modifiers?.length ? <small>{line.modifiers.map((modifier: any) => modifier.name).join(' · ')}</small> : null}</span><b>{fmt(line.lineMinor, payOrder.currency)}</b></div>)}<div className="receipt-preview-line"><span>{txt(lang, 'Subtotal', 'المجموع الفرعي')}</span><b>{fmt(payOrder.subtotalMinor, payOrder.currency)}</b></div>{payOrder.discountMinor>0&&<div className="receipt-preview-line"><span>{text('discount')}</span><b>−{fmt(payOrder.discountMinor, payOrder.currency)}</b></div>}{payOrder.serviceChargeEnabled&&<div className="receipt-preview-line"><span>{txt(lang, `Service charge (${payOrder.serviceChargePercent}%)`, `رسوم الخدمة (${payOrder.serviceChargePercent}٪)`)}</span><b>{fmt(payOrder.serviceChargeMinor, payOrder.currency)}</b></div>}{payOrder.vatEnabled&&<div className="receipt-preview-line"><span>{txt(lang, `VAT (${payOrder.vatPercent}%)`, `ضريبة القيمة المضافة (${payOrder.vatPercent}٪)`)}</span><b>{fmt(payOrder.vatMinor, payOrder.currency)}</b></div>}<div className="receipt-preview-line"><span>{text('total')}</span><b>{fmt(payOrder.totalMinor, payOrder.currency)}</b></div><div className="receipt-preview-line"><span>{text('paid')}</span><b>{fmt(payOrder.paidMinor, payOrder.currency)}</b></div><div className="receipt-preview-line receipt-preview-due"><span>{text('due')}</span><b>{fmt(payOrder.dueMinor, payOrder.currency)}</b></div><small className="subtle-note">{txt(lang, 'Invoice charges are the rates saved when this order was created.', 'رسوم الفاتورة هي النسب المحفوظة عند إنشاء هذا الطلب.')}</small><Button kind="quiet" onClick={() => setReceiptPreviewOrder(payOrder)}><ReceiptText size={15}/>{txt(lang, 'Receipt Preview', 'معاينة الإيصال')}</Button></div>
      <div className="settlement-fields"><Field label={`${txt(lang, 'Payment amount', 'مبلغ الدفع')} (${payOrder.currency})`}><Input type="number" min="0.01" step="0.01" inputMode="decimal" value={payAmount} onChange={(event) => setPayAmount(event.target.value)}/></Field><Field label={text('paymentMethod')}><Select value={payMethod} onChange={(event) => setPayMethod(event.target.value)}>{methods.map((method) => <option key={method} value={method}>{text(method)}</option>)}</Select></Field></div>
      {(() => { let amount = -1; try { amount = moneyMinor(payAmount || '0', payOrder.currency); } catch { /* invalid input keeps actions disabled */ } const full = amount === payOrder.dueMinor; const partial = amount > 0 && amount < payOrder.dueMinor; return <div className="settlement-actions">{full ? <><Button kind="success" disabled={busy} onClick={() => void pay('print')}><Printer size={15}/>{txt(lang, 'Print & Complete', 'طباعة وإتمام')}</Button><Button kind="secondary" disabled={busy} onClick={() => void pay('complete')}>{txt(lang, 'Complete Without Printing', 'إتمام دون طباعة')}</Button></> : partial ? <Button kind="secondary" disabled={busy} onClick={() => void pay('partial')}>{txt(lang, 'Record partial payment', 'تسجيل دفع جزئي')}</Button> : <Alert kind="warning">{txt(lang, 'Enter a valid amount no greater than the due balance.', 'أدخل مبلغاً صحيحاً لا يتجاوز الرصيد المستحق.')}</Alert>}<Button kind="quiet" disabled={busy} onClick={() => setPayOrder(null)}>{txt(lang, 'Cancel / Go Back', 'إلغاء / رجوع')}</Button></div>; })()}
    </section></div>}

    {receiptPreviewOrder && <div className="modal-backdrop"><section className="modal-card receipt-modal" role="dialog" aria-modal="true" aria-labelledby="cafe-receipt-preview-title"><div className="modal-heading"><h2 id="cafe-receipt-preview-title">{txt(lang, 'Receipt Preview', 'معاينة الإيصال')}</h2><Button kind="quiet" aria-label={text('close')} onClick={() => setReceiptPreviewOrder(null)}><X size={17}/></Button></div><Field label={txt(lang, 'Paper format', 'حجم الورق')}><Select value={receiptPaper} onChange={(event) => setReceiptPaper(event.target.value as ReceiptPaper)}><option value="a4">A4</option><option value="roll">{txt(lang, 'Receipt roll · 71.7 × 217 mm', 'لفة إيصال · 71.7 × 217 مم')}</option></Select></Field><div className="receipt-preview-stage" dangerouslySetInnerHTML={{ __html: cafeReceiptMarkup(receiptPreview(receiptPreviewOrder, user.name || ''), lang === 'ar' ? 'ar' : 'en', receiptPaper) }}/><div className="form-actions"><Button onClick={() => { const printed = printInvoice(receiptPreview(receiptPreviewOrder, user.name || ''), lang, receiptPaper); if (!printed) notify(txt(lang, 'Allow the receipt print window to open.', 'يرجى السماح بفتح نافذة طباعة الإيصال.'), 'warning'); }}><Printer size={15}/>{txt(lang, 'Print / Save as PDF', 'طباعة / حفظ كملف PDF')}</Button><Button kind="quiet" onClick={() => setReceiptPreviewOrder(null)}>{text('close')}</Button></div></section></div>}

    {refundOrder && <div className="modal-backdrop"><form className="modal-card" role="dialog" aria-modal="true" onSubmit={(event) => void refund(event)}><div className="modal-heading"><h2>{txt(lang, 'Record refund', 'تسجيل استرداد')}</h2><Button kind="quiet" type="button" aria-label={text('cancel')} onClick={() => setRefundOrder(null)}><X size={17}/></Button></div><Alert kind="warning">{refundOrder.invoiceNumber || refundOrder.id} · {txt(lang, 'Paid', 'المدفوع')}: {fmt(refundOrder.paidMinor, refundOrder.currency)}. {txt(lang, 'A refund is audited and cannot overwrite the original receipt.', 'يُسجل الاسترداد في سجل المراجعة ولا يستبدل الإيصال الأصلي.')}</Alert><Field label={`${text('amount')} (${refundOrder.currency})`}><Input type="number" min="0.01" max={moneyMajorString(refundOrder.paidMinor, refundOrder.currency)} step="0.01" value={refundAmount} onChange={(event) => setRefundAmount(event.target.value)} required/></Field><Field label={text('paymentMethod')}><Select value={refundMethod} onChange={(event) => setRefundMethod(event.target.value)}>{methods.map((method) => <option key={method} value={method}>{text(method)}</option>)}</Select></Field><Field label={text('reason')}><Textarea value={refundReason} onChange={(event) => setRefundReason(event.target.value)} maxLength={500} required/></Field><div className="form-actions"><Button kind="danger" type="submit" loading={busy}>{txt(lang, 'Save refund', 'حفظ الاسترداد')}</Button><Button kind="quiet" type="button" onClick={() => setRefundOrder(null)}>{text('cancel')}</Button></div></form></div>}

    {cancelOrder && <div className="modal-backdrop"><section className="modal-card" role="dialog" aria-modal="true"><h2>{txt(lang, 'Cancel this order?', 'إلغاء هذا الطلب؟')}</h2><Alert kind="warning">{txt(lang, 'The cancelled record remains in history; this action cannot be undone.', 'سيبقى الطلب الملغى في السجل؛ لا يمكن التراجع عن هذه العملية.')}</Alert><div className="form-actions"><Button kind="danger" disabled={busy} onClick={() => void confirmCancel()}>{txt(lang, 'Confirm cancellation', 'تأكيد الإلغاء')}</Button><Button kind="quiet" disabled={busy} onClick={() => setCancelOrder(null)}>{txt(lang, 'Cancel / Go Back', 'إلغاء / رجوع')}</Button></div></section></div>}
  </div>;
}

function OrderCard({ order, fmt, lang, text, statusLabel, busy, onStatus, onPay, onRefund, onPrint, canRefund, onCancel }: { order: any; fmt: (amount: number, currency?: string) => string; lang: string; text: (key: string) => string; statusLabel: (status: string) => string; busy: boolean; onStatus: (order: any, status: string) => void; onPay: (order: any) => void; onRefund: (order: any) => void; onPrint: (snapshot: any) => void; canRefund: boolean; onCancel: (order: any) => void }) {
  const nextStatus: Record<string, string> = { open: 'sent', sent: 'preparing', preparing: 'ready', ready: 'served' };
  const receipt = order.receiptSnapshot;
  const statusKind = ['served', 'paid'].includes(order.status) ? 'success' : order.status === 'cancelled' || order.status === 'refunded' ? 'danger' : order.status === 'ready' ? 'info' : 'warning';
  return <article className={`order-card order-${order.status}`}><div className="order-head"><div><strong>{order.stationLabel || (lang === 'ar' ? 'طلب' : 'Order')} <span className="id-short">#{String(order.id).slice(0, 8)}</span></strong><small>{formatDate(order.createdAt, lang)}{order.invoiceNumber ? ` · ${order.invoiceNumber}` : ''}</small></div><Badge kind={statusKind}>{statusLabel(order.status)}</Badge></div>
    <div className="order-lines">{(order.items || []).map((line: any) => <div key={line.id} className="order-line"><span><b>{line.quantity}×</b> {line.name}{line.modifiers?.length ? <small>{line.modifiers.map((modifier: any) => modifier.name).join(' · ')}</small> : null}{line.notes ? <small>{line.notes}</small> : null}</span><b>{fmt(line.lineMinor, order.currency)}</b></div>)}</div>
    <div className="order-total"><span>{text('total')}</span><strong>{fmt(order.totalMinor, order.currency)}</strong></div>{(order.serviceChargeEnabled||order.vatEnabled)&&<small className="subtle-note">{txt(lang, 'Includes', 'يشمل')}{order.serviceChargeEnabled?` · ${txt(lang, 'Service', 'خدمة')} ${order.serviceChargePercent}%`:''}{order.vatEnabled?` · VAT ${order.vatPercent}%`:''}</small>}{order.paidMinor > 0 && <div className="order-paid"><span>{text('paid')}</span><span>{fmt(order.paidMinor, order.currency)} · {text('due')}: {fmt(order.dueMinor, order.currency)}</span></div>}
    <div className="order-actions">{nextStatus[order.status] && <Button kind={order.status === 'ready' ? 'success' : 'secondary'} disabled={busy} onClick={() => onStatus(order, nextStatus[order.status])}>{order.status === 'open' ? <Send size={15}/> : order.status === 'ready' ? <CircleCheck size={15}/> : <ChefHat size={15}/>} {statusLabel(nextStatus[order.status])}</Button>}
      {order.status === 'served' && order.dueMinor > 0 && <Button disabled={busy} onClick={() => onPay(order)}><WalletCards size={15}/>{txt(lang, 'Preview / settle invoice', 'معاينة / تسوية الفاتورة')}</Button>}
      {['open', 'sent'].includes(order.status) && order.paidMinor === 0 && <Button kind="danger" disabled={busy} onClick={() => onCancel(order)}>{text('cancel')}</Button>}
      {receipt && <Button kind="secondary" disabled={busy} onClick={() => onPrint(receipt)}><Printer size={15}/>{txt(lang, 'Reprint saved invoice', 'إعادة طباعة الفاتورة المحفوظة')}</Button>}
      {canRefund && order.paidMinor > 0 && <Button kind="danger" disabled={busy} onClick={() => onRefund(order)}>{text('refund')}</Button>}
    </div>
  </article>;
}
