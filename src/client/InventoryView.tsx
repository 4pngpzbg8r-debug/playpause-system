import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Boxes, Download, ImagePlus, PackagePlus, Plus, RefreshCw, Save, ClipboardCheck, Trash2 } from 'lucide-react';
import { api, formatMoney, idempotencyKey, moneyMinor } from './api.js';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, SectionTitle, Textarea, formatDate } from './components.js';
import type { ViewProps } from './types.js';

type IngredientDraft = { inventoryItemId: string; amount: string; unit: string; wastePercent: string };
type ItemDraft = { name: string; unit: string; quantity: string; reorderLevel: string; category: string; sku: string; supplier: string; description: string; cost: string; costCurrency: string; imageKey: string | null };
type InventoryAlert = { id: string; itemId: string; itemName: string; unit: string; quantity: string; reorderLevel: string | null; openedAt: string; acknowledgedAt: string | null; acknowledgedBy: string | null; version: number };
const emptyItem: ItemDraft = { name: '', unit: '', quantity: '0', reorderLevel: '', category: '', sku: '', supplier: '', description: '', cost: '', costCurrency: 'EGP', imageKey: null };
const txt = (lang: string, en: string, ar: string) => lang === 'ar' ? ar : en;

export function InventoryView({ data, lang, text, refresh, notify }: ViewProps) {
  const [items, setItems] = useState<any[]>(data.inventory || []);
  const [alerts, setAlerts] = useState<InventoryAlert[]>(data.inventoryAlerts || []);
  const [recipes, setRecipes] = useState<any[]>([]);
  const [movements, setMovements] = useState<any[]>([]);
  const [stocktakes, setStocktakes] = useState<any[]>([]);
  const [selectedStocktake, setSelectedStocktake] = useState<any>(null);
  const [selectedMenuItem, setSelectedMenuItem] = useState('');
  const [recipeLines, setRecipeLines] = useState<IngredientDraft[]>([]);
  const [recipeWaste, setRecipeWaste] = useState('0');
  const [draft, setDraft] = useState<ItemDraft>(emptyItem);
  const [editing, setEditing] = useState<Record<string, ItemDraft>>({});
  const [adjustments, setAdjustments] = useState<Record<string, { delta: string; reason: string; type: string }>>({});
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const menuItems = (data.menu?.items || []).filter((item: any) => item.active);
  const filtered = useMemo(() => items.filter((item) => `${item.name} ${item.sku || ''} ${item.category || ''} ${item.supplier || ''}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())), [items, search]);
  const activeItems = items.filter((item) => item.active);
  const lowStock = activeItems.filter((item) => item.belowReorder).length;
  const outOfStock = activeItems.filter((item) => Number(item.quantity) === 0).length;

  const load = async () => {
    try {
      const [stock, recipeResult, takeResult, movementResult] = await Promise.all([
        api<any>('/api/public/inventory'), api<any>('/api/public/inventory/recipes'), api<any>('/api/public/inventory/stocktakes'), api<any>('/api/public/inventory/movements?limit=100'),
      ]);
      setItems(stock.items || []); setAlerts(stock.alerts || []); setRecipes(recipeResult.recipes || []); setStocktakes(takeResult.stocktakes || []); setMovements(movementResult.movements || []); setLoadError('');
    } catch (error: any) { setLoadError(error?.message || txt(lang, 'Could not load inventory data.', 'تعذر تحميل بيانات المخزون.')); }
  };
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (data.inventory) setItems(data.inventory); }, [data.inventory]);
  useEffect(() => { setAlerts(data.inventoryAlerts || []); }, [data.inventoryAlerts]);
  const run = async (fn: () => Promise<any>, success: string) => {
    setBusy(true);
    try { const result = await fn(); notify(success, 'success'); await refresh(); await load(); return result; }
    catch (error: any) { notify(error.message || txt(lang, 'The server did not confirm this operation.', 'لم يؤكد الخادم حفظ العملية.'), 'error'); return null; }
    finally { setBusy(false); }
  };
  const setItemField = (key: keyof ItemDraft, value: any) => setDraft((current) => ({ ...current, [key]: value }));
  const uploadPhoto = async (file: File | null) => {
    if (!file) return null;
    const body = new FormData(); body.append('kind', 'inventory'); body.append('file', file);
    const result = await api<any>('/api/public/uploads/images', { method: 'POST', body });
    return String(result.imageKey);
  };

  const createItem = async (event: FormEvent) => {
    event.preventDefault();
    await run(async () => {
      const imageKey = photoFile ? await uploadPhoto(photoFile) : null;
      const costMinor = draft.cost.trim() ? moneyMinor(draft.cost, draft.costCurrency) : null;
      const result = await api('/api/public/inventory', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({
        name: draft.name, unit: draft.unit, quantity: draft.quantity, reorderLevel: draft.reorderLevel || null, category: draft.category || null, sku: draft.sku || null, supplier: draft.supplier || null, description: draft.description || null, costMinor, costCurrency: draft.costCurrency, imageKey,
      }) });
      setDraft(emptyItem); setPhotoFile(null); return result;
    }, txt(lang, 'Inventory item and opening stock recorded.', 'تم تسجيل مادة المخزون والرصيد الافتتاحي.'));
  };

  const editDraft = (item: any) => setEditing((current) => ({ ...current, [item.id]: current[item.id] || ({
    name: item.name, unit: item.unit, quantity: item.quantity, reorderLevel: item.reorderLevel || '', category: item.category || '', sku: item.sku || '', supplier: item.supplier || '', description: item.description || '', cost: item.costMinor == null ? '' : String(item.costMinor / (10 ** 2)), costCurrency: item.costCurrency || 'EGP', imageKey: item.imageKey || null,
  }) }));
  const saveItem = async (item: any) => {
    const values = editing[item.id]; if (!values) return;
    await run(async () => {
      const costMinor = values.cost.trim() ? moneyMinor(values.cost, values.costCurrency) : null;
      await api(`/api/public/inventory/${item.id}`, { method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({
        name: values.name, unit: values.unit, active: item.active, expectedVersion: item.version, category: values.category || null, sku: values.sku || null, supplier: values.supplier || null, description: values.description || null, reorderLevel: values.reorderLevel || null, costMinor, costCurrency: values.costCurrency, imageKey: values.imageKey,
      }) }); setEditing((current) => { const next = { ...current }; delete next[item.id]; return next; });
    }, txt(lang, 'Inventory details saved.', 'تم حفظ بيانات المخزون.'));
  };
  const toggleItem = (item: any) => void run(() => api(`/api/public/inventory/${item.id}`, { method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ name: item.name, unit: item.unit, active: !item.active, expectedVersion: item.version }) }), txt(lang, 'Inventory item status updated.', 'تم تحديث حالة مادة المخزون.'));
  const adjustItem = (item: any) => {
    const input = adjustments[item.id];
    if (!input?.delta || input.reason.trim().length < 2) return notify(txt(lang, 'Enter a movement quantity and clear reason.', 'أدخل كمية الحركة وسبباً واضحاً.'), 'error');
    return void run(() => api(`/api/public/inventory/${item.id}/movements`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ delta: input.delta, reason: input.reason, type: input.type, expectedVersion: item.version }) }), txt(lang, 'Stock movement saved.', 'تم حفظ حركة المخزون.'));
  };
  const updateAdjustment = (id: string, patch: any) => setAdjustments((current) => ({ ...current, [id]: { ...(current[id] || { delta: '', reason: '', type: 'adjustment' }), ...patch } }));
  const acknowledgeAlert = (alert: InventoryAlert) => void run(
    () => api(`/api/public/inventory/alerts/${alert.id}/acknowledge`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({}) }),
    txt(lang, 'Low-stock alert acknowledged.', 'تم تأكيد تنبيه انخفاض المخزون.'),
  );

  const selectRecipeItem = (menuItemId: string) => {
    setSelectedMenuItem(menuItemId);
    const recipe = recipes.find((row) => row.menuItemId === menuItemId);
    setRecipeWaste(String(recipe?.wastePercent ?? 0));
    setRecipeLines((recipe?.lines || []).map((line: any) => ({ inventoryItemId: line.inventoryItemId, amount: line.amount, unit: line.unit, wastePercent: String(line.wastePercent ?? 0) })));
  };
  const saveRecipe = async (event: FormEvent) => {
    event.preventDefault();
    const recipe = recipes.find((row) => row.menuItemId === selectedMenuItem);
    if (!selectedMenuItem || !recipeLines.length || recipeLines.some((line) => !line.inventoryItemId || !line.amount || !line.unit)) return notify(txt(lang, 'Choose a menu item and complete each recipe line.', 'اختر منتجاً وأكمل جميع مكونات الوصفة.'), 'error');
    await run(() => api(`/api/public/inventory/recipes/${selectedMenuItem}`, { method: 'PUT', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ expectedVersion: recipe?.version ?? 0, wastePercent: Number(recipeWaste), lines: recipeLines.map((line) => ({ ...line, wastePercent: Number(line.wastePercent) })) }) }), txt(lang, 'Recipe version saved. Future café settlement will use its order-time snapshot.', 'تم حفظ إصدار الوصفة؛ ستستخدم تسوية طلبات المقهى نسخة وقت الطلب.'));
  };
  const updateRecipeLine = (index: number, patch: Partial<IngredientDraft>) => setRecipeLines((current) => current.map((line, i) => i === index ? { ...line, ...patch } : line));

  const createStocktake = async () => {
    const result = await run(() => api<any>('/api/public/inventory/stocktakes', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ notes: '' }) }), txt(lang, 'Draft stocktake created with current expected balances.', 'تم إنشاء جرد أولي بالأرصدة الحالية.'));
    if (result?.stocktake) setSelectedStocktake(result.stocktake);
  };
  const openStocktake = async (id: string) => {
    try { const result = await api<any>(`/api/public/inventory/stocktakes/${id}`); setSelectedStocktake(result.stocktake); }
    catch (error: any) { notify(error.message, 'error'); }
  };
  const saveCount = async (line: any) => {
    const result = await run(() => api<any>(`/api/public/inventory/stocktakes/${selectedStocktake.id}/lines/${line.inventoryItemId}`, { method: 'PUT', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ expectedVersion: selectedStocktake.version, counted: line.countedDraft ?? line.counted ?? line.expected, reason: line.reasonDraft ?? line.reason ?? null }) }), txt(lang, 'Physical count saved.', 'تم حفظ الكمية الفعلية.'));
    if (result) { const next = await api<any>(`/api/public/inventory/stocktakes/${selectedStocktake.id}`); setSelectedStocktake(next.stocktake); }
  };
  const finalizeStocktake = async () => {
    if (!selectedStocktake) return;
    await run(() => api(`/api/public/inventory/stocktakes/${selectedStocktake.id}/finalize`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ expectedVersion: selectedStocktake.version }) }), txt(lang, 'Stocktake finalized and ledger adjustments recorded.', 'تم اعتماد الجرد وتسجيل الفروقات في السجل.'));
    setSelectedStocktake(null);
  };

  return <div className="view-stack inventory-workspace">
    <PageHeader title={text('inventory')} subtitle={txt(lang, 'Versioned ingredients, actual movements, saved recipes and reconciled counts.', 'مكونات بإصدارات وحركات فعلية ووصفات محفوظة وجرد قابل للتسوية.')} action={<div className="inline-actions"><Badge kind={lowStock ? 'warning' : 'success'}>{lowStock} {txt(lang, 'low stock', 'منخفض')}</Badge><Badge kind={outOfStock ? 'danger' : 'neutral'}>{outOfStock} {txt(lang, 'out of stock', 'نفد')}</Badge><a className="button button-quiet" href="/api/public/inventory/export.csv"><Download size={15}/>{txt(lang, 'Export CSV', 'تصدير CSV')}</a><Button kind="quiet" onClick={() => void load()}><RefreshCw size={15}/>{text('refresh')}</Button></div>}/>
    {loadError && <Alert kind="warning">{loadError}</Alert>}
    <div className="inventory-kpis"><Card><small>{txt(lang, 'Active stock items', 'مواد نشطة')}</small><strong>{activeItems.length}</strong></Card><Card><small>{txt(lang, 'Low stock', 'مخزون منخفض')}</small><strong>{lowStock}</strong></Card><Card><small>{txt(lang, 'Out of stock', 'نفد من المخزون')}</small><strong>{outOfStock}</strong></Card><Card><small>{txt(lang, 'Active menu recipes', 'وصفات فعالة')}</small><strong>{recipes.length}</strong></Card></div>

    {alerts.length > 0 && <Card className="inventory-card"><SectionTitle><Boxes size={17}/>{txt(lang, 'Persistent low-stock alerts', 'تنبيهات المخزون المنخفض')}</SectionTitle><div className="inventory-list">{alerts.map((alert) => <article className="inventory-item" key={alert.id}><div className="inventory-info"><strong>{alert.itemName}</strong><small>{txt(lang, 'Current stock', 'المخزون الحالي')}: {alert.quantity} {alert.unit} · {txt(lang, 'Reorder at', 'حد إعادة الطلب')}: {alert.reorderLevel} {alert.unit}</small><small>{txt(lang, 'Opened', 'تاريخ التنبيه')}: {formatDate(alert.openedAt, lang)}</small><Badge kind={alert.acknowledgedAt ? 'success' : 'warning'}>{alert.acknowledgedAt ? txt(lang, 'Acknowledged', 'تم التأكيد') : txt(lang, 'Needs review', 'بحاجة للمراجعة')}</Badge></div>{!alert.acknowledgedAt && <div className="inventory-adjust"><Button disabled={busy} onClick={() => acknowledgeAlert(alert)}><ClipboardCheck size={15}/>{txt(lang, 'Acknowledge', 'تأكيد')}</Button></div>}</article>)}</div></Card>}

    <Card className="form-card"><SectionTitle><PackagePlus size={17}/>{txt(lang, 'Add stock item', 'إضافة مادة للمخزون')}</SectionTitle><form className="inventory-create extended-inventory-form" onSubmit={(event) => void createItem(event)}>
      <Field label={text('itemName')}><Input value={draft.name} onChange={(event) => setItemField('name', event.target.value)} maxLength={191} required/></Field>
      <Field label={txt(lang, 'SKU', 'رمز المخزون')}><Input value={draft.sku} onChange={(event) => setItemField('sku', event.target.value)} maxLength={100}/></Field>
      <Field label={txt(lang, 'Category', 'الفئة')}><Input value={draft.category} onChange={(event) => setItemField('category', event.target.value)} maxLength={191}/></Field>
      <Field label={text('unit')}><Input value={draft.unit} onChange={(event) => setItemField('unit', event.target.value)} maxLength={32} placeholder={txt(lang, 'piece, g, kg, ml, L, pack', 'قطعة، جم، كجم، مل، لتر، عبوة')} required/></Field>
      <Field label={txt(lang, 'Opening quantity', 'الرصيد الافتتاحي')}><Input type="number" min="0" step="0.001" value={draft.quantity} onChange={(event) => setItemField('quantity', event.target.value)} required/></Field>
      <Field label={text('reorderLevel')}><Input type="number" min="0" step="0.001" value={draft.reorderLevel} onChange={(event) => setItemField('reorderLevel', event.target.value)}/></Field>
      <Field label={txt(lang, 'Supplier', 'المورد')}><Input value={draft.supplier} onChange={(event) => setItemField('supplier', event.target.value)} maxLength={191}/></Field>
      <Field label={txt(lang, 'Unit purchase cost', 'تكلفة الوحدة')}><Input type="number" min="0" step="0.01" inputMode="decimal" value={draft.cost} onChange={(event) => setItemField('cost', event.target.value)}/></Field>
      <Field label={txt(lang, 'Cost currency', 'عملة التكلفة')}><Input value={draft.costCurrency} onChange={(event) => setItemField('costCurrency', event.target.value.toUpperCase())} minLength={3} maxLength={3}/></Field>
      <Field label={txt(lang, 'Product photo', 'صورة المنتج')}><Input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => setPhotoFile(event.target.files?.[0] || null)}/></Field>
      <Field label={txt(lang, 'Description', 'الوصف')}><Textarea value={draft.description} onChange={(event) => setItemField('description', event.target.value)} maxLength={1000}/></Field>
      <Button type="submit" loading={busy}><Plus size={15}/>{txt(lang, 'Save stock item', 'حفظ مادة المخزون')}</Button>
    </form></Card>

    <Card className="inventory-card"><SectionTitle><Boxes size={17}/>{txt(lang, 'Stock, costs and movements', 'المخزون والتكلفة والحركات')}</SectionTitle><Field label={txt(lang, 'Search name, SKU, category or supplier', 'البحث بالاسم أو الرمز أو الفئة أو المورد')}><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={txt(lang, 'Search inventory', 'بحث المخزون')}/></Field>
      {filtered.length === 0 ? <EmptyState title={text('noData')}/> : <div className="inventory-list">{filtered.map((item: any) => {
        const edit = editing[item.id];
        return <article key={item.id} className={`inventory-item ${!item.active ? 'inventory-inactive' : ''}`}>
          <div className="inventory-info">{item.imageUrl && <img className="inventory-product-image" src={item.imageUrl} alt="" loading="lazy"/>}<strong>{item.name}</strong><small>{item.sku || '—'} · {item.category || '—'} · {item.supplier || '—'}</small><b>{item.quantity} {item.unit}</b>{item.costMinor != null && <small>{txt(lang, 'Cost', 'التكلفة')}: {formatMoney(item.costMinor, item.costCurrency, lang)} / {item.unit}</small>}{item.reorderLevel !== null && <small>{text('reorderLevel')}: {item.reorderLevel}</small>}{item.belowReorder && <Badge kind={Number(item.quantity) === 0 ? 'danger' : 'warning'}>{Number(item.quantity) === 0 ? txt(lang, 'Out of stock', 'نفد') : txt(lang, 'Reorder', 'إعادة الطلب')}</Badge>}<small>{item.active ? text('active') : text('inactive')} · v{item.version}</small></div>
          <div className="inventory-adjust">
            {edit ? <><div className="inventory-edit-grid"><Field label={text('itemName')}><Input value={edit.name} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, name: event.target.value } }))}/></Field><Field label={text('unit')}><Input value={edit.unit} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, unit: event.target.value } }))}/></Field><Field label={txt(lang, 'Category', 'الفئة')}><Input value={edit.category} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, category: event.target.value } }))}/></Field><Field label={txt(lang, 'SKU', 'رمز المخزون')}><Input value={edit.sku} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, sku: event.target.value } }))}/></Field><Field label={txt(lang, 'Supplier', 'المورد')}><Input value={edit.supplier} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, supplier: event.target.value } }))}/></Field><Field label={text('reorderLevel')}><Input type="number" min="0" step="0.001" value={edit.reorderLevel} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, reorderLevel: event.target.value } }))}/></Field><Field label={txt(lang, 'Unit cost', 'تكلفة الوحدة')}><Input type="number" min="0" step="0.01" value={edit.cost} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, cost: event.target.value } }))}/></Field><Field label={txt(lang, 'Cost currency', 'عملة التكلفة')}><Input value={edit.costCurrency} maxLength={3} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, costCurrency: event.target.value.toUpperCase() } }))}/></Field><Field label={txt(lang, 'Description', 'الوصف')}><Input value={edit.description} onChange={(event) => setEditing((current) => ({ ...current, [item.id]: { ...edit, description: event.target.value } }))}/></Field><Field label={txt(lang, 'Replace photo', 'استبدال الصورة')}><Input type="file" accept="image/png,image/jpeg,image/webp" onChange={async (event) => { const file = event.target.files?.[0]; if (!file) return; try { const key = await uploadPhoto(file); setEditing((current) => ({ ...current, [item.id]: { ...edit, imageKey: key } })); } catch (error: any) { notify(error.message, 'error'); } }}/></Field></div><div className="inline-actions"><Button disabled={busy} onClick={() => void saveItem(item)}><Save size={15}/>{text('save')}</Button><Button kind="quiet" onClick={() => setEditing((current) => { const next = { ...current }; delete next[item.id]; return next; })}>{text('cancel')}</Button></div></> : <>
              <Field label={txt(lang, 'Movement quantity (+/-)', 'كمية الحركة (+/-)')}><Input type="number" step="0.001" value={adjustments[item.id]?.delta || ''} placeholder="2.000 or -1.000" onChange={(event) => updateAdjustment(item.id, { delta: event.target.value })} disabled={!item.active}/></Field>
              <Field label={txt(lang, 'Movement type', 'نوع الحركة')}><Select value={adjustments[item.id]?.type || 'adjustment'} onChange={(event) => updateAdjustment(item.id, { type: event.target.value })}><option value="purchase">{txt(lang, 'Purchase/received', 'شراء/استلام')}</option><option value="adjustment">{txt(lang, 'Adjustment', 'تسوية')}</option><option value="damage">{txt(lang, 'Damage', 'تالف')}</option><option value="waste">{txt(lang, 'Waste/spoilage', 'هالك')}</option><option value="return">{txt(lang, 'Return', 'مرتجع')}</option></Select></Field>
              <Field label={text('reason')}><Input maxLength={500} value={adjustments[item.id]?.reason || ''} onChange={(event) => updateAdjustment(item.id, { reason: event.target.value })} disabled={!item.active}/></Field>
              <div className="inline-actions"><Button kind="secondary" disabled={busy || !item.active} onClick={() => void adjustItem(item)}>{text('save')} movement</Button><Button kind="quiet" disabled={busy} onClick={() => editDraft(item)}>{txt(lang, 'Edit details', 'تعديل البيانات')}</Button><Button kind="quiet" disabled={busy} onClick={() => toggleItem(item)}>{text(item.active ? 'deactivate' : 'activate')}</Button></div>
            </>}
          </div>
        </article>;
      })}</div>}
    </Card>

    <Card className="inventory-recipe-panel"><SectionTitle>{txt(lang, 'Café recipes / BOM', 'وصفات المقهى')}</SectionTitle><Alert kind="info">{txt(lang, 'Recipe changes are versioned. Each order snapshots the active recipe when its lines are created; stock is deducted once, transactionally, only when the entire order is settled.', 'تُحفظ الوصفات بإصدارات. تُسجل كل طلب نسخة من الوصفة عند إضافة البند؛ ويُخصم المخزون مرة واحدة داخل المعاملة عند تسوية الطلب بالكامل.')}</Alert>
      {menuItems.length === 0 ? <EmptyState title={txt(lang, 'No active menu items', 'لا توجد منتجات نشطة')} detail={txt(lang, 'Add a menu item before configuring its recipe.', 'أضف منتجاً للقائمة قبل إعداد وصفته.')}/> : <form className="stack" onSubmit={(event) => void saveRecipe(event)}><Field label={txt(lang, 'Menu item', 'منتج القائمة')}><Select value={selectedMenuItem} onChange={(event) => selectRecipeItem(event.target.value)}><option value="">{txt(lang, 'Select menu item', 'اختر منتجاً')}</option>{menuItems.map((item: any) => <option key={item.id} value={item.id}>{item.nameAr || item.name}</option>)}</Select></Field>
        {selectedMenuItem && <><Field label={txt(lang, 'Recipe waste %', 'هالك الوصفة %')}><Input type="number" min="0" max="100" step="0.01" value={recipeWaste} onChange={(event) => setRecipeWaste(event.target.value)}/></Field><div className="recipe-lines">{recipeLines.map((line, index) => <div className="recipe-line" key={`${line.inventoryItemId}-${index}`}><Field label={txt(lang, 'Ingredient', 'المكون')}><Select value={line.inventoryItemId} onChange={(event) => { const item = items.find((row) => row.id === event.target.value); updateRecipeLine(index, { inventoryItemId: event.target.value, unit: item?.unit || line.unit }); }}><option value="">{txt(lang, 'Select stock item', 'اختر مادة مخزون')}</option>{activeItems.map((item: any) => <option key={item.id} value={item.id}>{item.name} · {item.quantity} {item.unit}</option>)}</Select></Field><Field label={txt(lang, 'Amount per item', 'الكمية لكل منتج')}><Input type="number" min="0.001" step="0.001" value={line.amount} onChange={(event) => updateRecipeLine(index, { amount: event.target.value })}/></Field><Field label={text('unit')}><Input value={line.unit} onChange={(event) => updateRecipeLine(index, { unit: event.target.value })}/></Field><Field label={txt(lang, 'Ingredient waste %', 'هالك المكون %')}><Input type="number" min="0" max="100" step="0.01" value={line.wastePercent} onChange={(event) => updateRecipeLine(index, { wastePercent: event.target.value })}/></Field><Button kind="quiet" aria-label={txt(lang, 'Remove ingredient', 'حذف المكون')} onClick={() => setRecipeLines((current) => current.filter((_, i) => i !== index))}><Trash2 size={15}/></Button></div>)}</div><div className="inline-actions"><Button kind="secondary" type="button" onClick={() => setRecipeLines((current) => [...current, { inventoryItemId: '', amount: '', unit: '', wastePercent: '0' }])}><Plus size={15}/>{txt(lang, 'Add ingredient', 'إضافة مكون')}</Button><Button type="submit" loading={busy}><Save size={15}/>{txt(lang, 'Save new recipe version', 'حفظ إصدار جديد للوصفة')}</Button></div>{recipes.find((row) => row.menuItemId === selectedMenuItem) && <small>{txt(lang, 'Current recipe', 'الوصفة الحالية')}: v{recipes.find((row) => row.menuItemId === selectedMenuItem).version}</small>}</>}
      </form>}
    </Card>

    <Card className="inventory-stocktake-panel"><SectionTitle extra={<Button kind="secondary" disabled={busy || !activeItems.length} onClick={() => void createStocktake()}><ClipboardCheck size={15}/>{txt(lang, 'Start stocktake', 'بدء جرد')}</Button>}>{txt(lang, 'Stocktake', 'الجرد الفعلي')}</SectionTitle><p className="subtle-note">{txt(lang, 'Finalization requires a complete count, a reason for every variance, and unchanged stock versions since the count began. Corrections are appended to the ledger.', 'يتطلب الاعتماد اكتمال العد وسبباً لكل فرق وثبات إصدارات المخزون منذ بداية الجرد. تُضاف التسويات إلى سجل الحركات.')}</p>
      <div className="inventory-stocktake-layout"><div className="stocktake-list">{stocktakes.map((stocktake) => <button className={`stocktake-list-item ${selectedStocktake?.id === stocktake.id ? 'selected' : ''}`} key={stocktake.id} onClick={() => void openStocktake(stocktake.id)}><b>{formatDate(stocktake.createdAt, lang)}</b><span>{stocktake.status} · {stocktake.countedCount}/{stocktake.lineCount}</span></button>)}</div>
        {selectedStocktake ? <div className="stocktake-detail"><SectionTitle>{txt(lang, 'Stocktake', 'الجرد')} · {selectedStocktake.status} · v{selectedStocktake.version}</SectionTitle>{selectedStocktake.status !== 'draft' && <Badge kind="success">{txt(lang, 'Finalized', 'معتمد')}</Badge>}{selectedStocktake.lines.map((line: any) => <div className="stocktake-line" key={line.inventoryItemId}><div><b>{line.name}</b><small>{txt(lang, 'Expected', 'المتوقع')}: {line.expected} {line.unit} · {txt(lang, 'Current', 'الحالي')}: {line.currentQuantity}</small></div>{selectedStocktake.status === 'draft' ? <><Field label={txt(lang, 'Counted', 'الفعلي')}><Input type="number" min="0" step="0.001" value={line.countedDraft ?? line.counted ?? ''} placeholder={line.expected} onChange={(event) => setSelectedStocktake((current: any) => ({ ...current, lines: current.lines.map((row: any) => row.inventoryItemId === line.inventoryItemId ? { ...row, countedDraft: event.target.value } : row) }))}/></Field><Field label={txt(lang, 'Variance reason', 'سبب الفرق')}><Input value={line.reasonDraft ?? line.reason ?? ''} onChange={(event) => setSelectedStocktake((current: any) => ({ ...current, lines: current.lines.map((row: any) => row.inventoryItemId === line.inventoryItemId ? { ...row, reasonDraft: event.target.value } : row) }))}/></Field><Button kind="quiet" disabled={busy} onClick={() => void saveCount(line)}>{txt(lang, 'Save count', 'حفظ العد')}</Button></> : <Badge kind={Number(line.variance || 0) === 0 ? 'success' : 'warning'}>{txt(lang, 'Variance', 'الفرق')}: {line.variance} {line.unit}</Badge>}</div>)}
          {selectedStocktake.status === 'draft' && <Button kind="danger" disabled={busy || selectedStocktake.lines.some((line: any) => line.counted == null)} onClick={() => void finalizeStocktake()}>{txt(lang, 'Review and finalize stocktake', 'مراجعة واعتماد الجرد')}</Button>}
        </div> : <EmptyState title={txt(lang, 'Select a stocktake', 'اختر جرداً')}/>}</div>
    </Card>

    <Card className="compact-table"><SectionTitle>{txt(lang, 'Recent stock movements', 'حركات المخزون الأخيرة')}</SectionTitle>{movements.length ? <div className="inventory-movement-list">{movements.slice(0, 60).map((movement) => <div key={movement.id} className="inventory-movement-row"><div><b>{movement.itemName}</b><small>{formatDate(movement.createdAt, lang)} · {movement.type} · {movement.reason}</small></div><span className={Number(movement.delta) < 0 ? 'inventory-negative' : 'inventory-positive'}>{Number(movement.delta) > 0 ? '+' : ''}{movement.delta} {movement.unit}</span></div>)}</div> : <EmptyState title={text('noData')}/>}</Card>
  </div>;
}
