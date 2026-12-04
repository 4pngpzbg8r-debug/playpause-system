import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as db from '@/server/db.server';
import { withTransaction, type TxConnection } from '@/server/db.server';
import { findIdempotent, lockAppState, requiredIdempotencyKey, requireUser, saveIdempotent, writeAudit, writeEvent, readJson, type AppUser } from '@/server/http.server';
import { publicImageUrl } from '@/server/api/storage.server';
import type { ApiRoute } from './router.server';

export const routes: ApiRoute[] = [];

// Small local response adapter preserves the legacy handlers' exact error bodies.
// Authentication, request decoding and responses use the hosted runtime only.
type InventoryRequest = {
  actor: AppUser;
  body: any;
  params: Record<string, string>;
  query: Record<string, string>;
  headers: Headers;
};
class InventoryResponse {
  private statusCode = 200;
  private headers = new Headers();
  status(code: number) { this.statusCode = code; return this; }
  json(body: unknown) { return Response.json(body, { status: this.statusCode, headers: this.headers }); }
  setHeader(name: string, value: string) { this.headers.set(name, value); }
  type(value: string) { this.headers.set('Content-Type', value); return this; }
  send(body: string) { return new Response(body, { status: this.statusCode, headers: this.headers }); }
}
function register(method: string, pattern: string, handler: (req: InventoryRequest, res: InventoryResponse, next: (error: unknown) => never) => Promise<Response | undefined>) {
  routes.push({ method, pattern, handler: async ({ request, params }) => {
    const actor = await requireUser(request, ['management']);
    const body = method === 'GET' ? undefined : await readJson(request);
    const response = await handler({ actor, body, params, query: Object.fromEntries(new URL(request.url).searchParams), headers: request.headers }, new InventoryResponse(), (error) => { throw error; });
    if (!response) throw new Error('Inventory handler did not return a response.');
    return response;
  } });
}
const scale = 1000;
const fromMilli = (value: number) => (value / 1000).toFixed(3);
function toMilli(value: string) {
  const [whole, fraction = ''] = value.split('.');
  const amount = Number(whole) * 1000 + Number((fraction + '000').slice(0, 3));
  if (!Number.isSafeInteger(amount)) throw new Error('Quantity exceeds the supported inventory range.');
  return amount;
}
function normalizedUnit(raw: string) {
  const unit = raw.trim().toLocaleLowerCase().replace(/[\s._-]+/g, '');
  if (['g', 'gram', 'grams', 'gm', 'جرام', 'جم', 'غرام'].includes(unit)) return { family: 'mass', base: 1 };
  if (['kg', 'kgs', 'kilogram', 'kilograms', 'كجم', 'كيلوجرام', 'كغ'].includes(unit)) return { family: 'mass', base: scale };
  if (['ml', 'milliliter', 'milliliters', 'مل', 'ملل'].includes(unit)) return { family: 'volume', base: 1 };
  if (['l', 'lt', 'liter', 'litre', 'liters', 'litres', 'لتر'].includes(unit)) return { family: 'volume', base: scale };
  if (['piece', 'pieces', 'pc', 'pcs', 'unit', 'units', 'قطعة', 'قطع'].includes(unit)) return { family: 'count', base: 1 };
  if (['pack', 'packs', 'package', 'packages', 'عبوة', 'عبوات'].includes(unit)) return { family: 'pack', base: 1 };
  return { family: `custom:${unit}`, base: 1 };
}

function unitsCompatible(fromUnit: string, toUnit: string) { return normalizedUnit(fromUnit).family === normalizedUnit(toUnit).family; }

const quantityText = z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/);
const label = (max: number) => z.string().trim().max(max).nullable().optional();
const stableImageKey = z.string().regex(/^playpause\/(?:inventory|menu)\/[A-Za-z0-9._-]{1,180}\.(?:png|jpe?g|webp)$/i).nullable().optional();
const itemSchema = z.object({
  name: z.string().trim().min(1).max(191), unit: z.string().trim().min(1).max(32), quantity: quantityText,
  reorderLevel: quantityText.nullable().optional(), category: label(191), sku: z.string().trim().min(1).max(100).nullable().optional(),
  supplier: label(191), description: label(1000), costMinor: z.number().int().safe().nonnegative().nullable().optional(),
  costCurrency: z.string().regex(/^[A-Z]{3}$/).optional(), imageKey: stableImageKey,
}).strict();
const movementKind = z.enum(['purchase', 'adjustment', 'damage', 'waste', 'return', 'stocktake']);
const recipeLineSchema = z.object({ inventoryItemId: z.string().uuid(), amount: quantityText.refine((value) => Number(value) > 0), unit: z.string().trim().min(1).max(32), wastePercent: z.number().min(0).max(100).default(0) }).strict();
const recipeSchema = z.object({ expectedVersion: z.number().int().safe().min(0), wastePercent: z.number().min(0).max(100).default(0), lines: z.array(recipeLineSchema).min(1).max(60) }).strict();

function quantityMilli(value: string) { return toMilli(value); }
function q(value: number | string | null) { return value == null ? null : Number(value).toFixed(3); }
function textOrNull(value: string | null | undefined) { return value?.trim() || null; }
function sha(value: string) { return createHash('sha256').update(value).digest('hex'); }
function parseKey(req: any, res: any) { try { return requiredIdempotencyKey({ headers: req.headers } as Request); } catch (error: any) { res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); return null; } }
function csv(value: unknown) { const raw = String(value ?? ''); return `"${raw.replace(/"/g, '""')}"`; }

function itemView(row: any) {
  const quantity = Number(row.quantity);
  const reorder = row.reorder_level == null ? null : Number(row.reorder_level);
  return {
    id: String(row.id), name: String(row.name), unit: String(row.unit), quantity: q(quantity),
    reorderLevel: q(reorder), active: Boolean(row.active), version: Number(row.version),
    category: row.category ?? null, sku: row.sku ?? null, supplier: row.supplier ?? null,
    description: row.description ?? null, costMinor: row.cost_minor == null ? null : Number(row.cost_minor),
    costCurrency: row.cost_currency || 'EGP', imageKey: row.image_key ?? null,
    imageUrl: row.image_key ? publicImageUrl(String(row.image_key)) : null,
    belowReorder: Boolean(row.active && reorder !== null && quantity <= reorder), updatedAt: row.updated_at,
  };
}

function inventoryAlertView(row: any) {
  return {
    id: String(row.id),
    itemId: String(row.item_id),
    itemName: String(row.item_name),
    unit: String(row.unit),
    quantity: q(Number(row.current_quantity)),
    reorderLevel: q(row.reorder_level == null ? null : Number(row.reorder_level)),
    openedAt: row.opened_at,
    acknowledgedAt: row.acknowledged_at ?? null,
    acknowledgedBy: row.acknowledged_by == null ? null : String(row.acknowledged_by),
    version: Number(row.version),
  };
}

async function stocktakeView(connection: TxConnection, id: string) {
  const headers = await connection.rows('SELECT * FROM inventory_stocktakes WHERE id=?', [id]);
  const header = headers[0]; if (!header) return null;
  const lines = await connection.rows(
    `SELECT l.*,i.name AS item_name,i.unit AS item_unit,i.sku AS item_sku,i.quantity AS current_quantity,i.version AS current_version
     FROM inventory_stocktake_lines l JOIN inventory_items i ON i.id=l.inventory_item_id
     WHERE l.stocktake_id=? ORDER BY i.name,i.id`, [id],
  );
  return {
    id: String(header.id), status: String(header.status), notes: header.notes,
    version: Number(header.version), createdBy: String(header.created_by), finalizedBy: header.finalized_by ?? null,
    createdAt: header.created_at, finalizedAt: header.finalized_at,
    lines: lines.map((line: any) => ({ id: String(line.id), inventoryItemId: String(line.inventory_item_id), name: String(line.item_name), unit: String(line.item_unit), sku: line.item_sku ?? null, expected: fromMilli(Number(line.expected_milli)), expectedVersion: Number(line.expected_version), counted: line.counted_milli == null ? null : fromMilli(Number(line.counted_milli)), variance: line.counted_milli == null ? null : fromMilli(Number(line.counted_milli) - Number(line.expected_milli)), reason: line.reason, currentQuantity: q(Number(line.current_quantity)), currentVersion: Number(line.current_version) })),
  };
}

register('GET', '/api/inventory', async (req, res, next) => {
  try {
    const rows = await db.rows(
      'SELECT id,name,unit,quantity,reorder_level,active,version,updated_at,category,sku,supplier,description,cost_minor,cost_currency,image_key FROM inventory_items ORDER BY active DESC,name,id LIMIT 500',
    );
    const items = (rows as any[]).map(itemView);
    const active = items.filter((item) => item.active);
    const recentRows = await db.rows(
      `SELECT m.id,m.item_id,m.delta_milli,m.before_milli,m.after_milli,m.reason,m.movement_type,m.order_id,m.created_by,m.created_at,i.name AS item_name,i.unit
       FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id ORDER BY m.created_at DESC,m.id DESC LIMIT 100`,
    );
    const recipeRows = await db.rows(
      `SELECT r.id,r.menu_item_id,r.version,r.waste_percent,r.active,r.created_at,m.name AS menu_item_name
       FROM inventory_recipes r JOIN menu_items m ON m.id=r.menu_item_id WHERE r.active=TRUE ORDER BY m.name,r.version DESC LIMIT 500`,
    );
    const alertRows = await db.rows(
      `SELECT a.id,a.item_id,a.current_quantity,a.reorder_level,a.opened_at,a.acknowledged_at,a.acknowledged_by,a.version,i.name AS item_name,i.unit
       FROM inventory_alerts a JOIN inventory_items i ON i.id=a.item_id
       WHERE a.resolved_at IS NULL ORDER BY a.opened_at DESC,a.id LIMIT 500`,
    );
    return res.json({
      items,
      stats: { totalItems: active.length, lowStock: active.filter((x) => x.belowReorder).length, outOfStock: active.filter((x) => Number(x.quantity) === 0).length },
      alerts: (alertRows as any[]).map(inventoryAlertView),
      recentMovements: (recentRows as any[]).map((x) => ({ id: String(x.id), itemId: String(x.item_id), itemName: String(x.item_name), unit: String(x.unit), delta: fromMilli(Number(x.delta_milli)), before: fromMilli(Number(x.before_milli)), after: fromMilli(Number(x.after_milli)), reason: String(x.reason), type: String(x.movement_type), orderId: x.order_id ?? null, createdBy: String(x.created_by), createdAt: x.created_at })),
      recipeCount: (recipeRows as any[]).length,
    });
  } catch (error) { next(error); }
});

register('POST', '/api/inventory/alerts/:id/acknowledge', async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!z.string().uuid().safeParse(id).success) return res.status(400).json({ error: 'invalid_inventory_alert_id' });
  if (!parseKey(req, res)) return;
  const actor = req.actor;
  try {
    const rows = await db.rows(
      `WITH acknowledged AS (
         UPDATE inventory_alerts
         SET acknowledged_at=now(),acknowledged_by=?,version=version+1,updated_at=now()
         WHERE id=? AND resolved_at IS NULL AND acknowledged_at IS NULL
         RETURNING id,item_id,current_quantity,reorder_level,opened_at,acknowledged_at,acknowledged_by,version
       ), touched_item AS (
         UPDATE inventory_items
         SET version=version+1,updated_at=now()
         WHERE id=(SELECT item_id FROM acknowledged)
         RETURNING id
       ), logged AS (
         INSERT INTO audit_log (actor_id,action,entity,entity_id,after_json)
         SELECT ?,'inventory.alert_acknowledged','inventory_alert',id::text,
           jsonb_build_object('itemId',item_id::text,'acknowledgedAt',acknowledged_at)
         FROM acknowledged
         RETURNING id
       )
       SELECT a.id,a.item_id,a.current_quantity,a.reorder_level,a.opened_at,a.acknowledged_at,a.acknowledged_by,a.version,i.name AS item_name,i.unit
       FROM acknowledged a JOIN inventory_items i ON i.id=a.item_id`,
      [actor.id, id, actor.id],
    );
    const row = (rows as any[])[0];
    if (row) return res.json({ alert: inventoryAlertView(row) });

    const existingRows = await db.rows(
      `SELECT a.id,a.item_id,a.current_quantity,a.reorder_level,a.opened_at,a.acknowledged_at,a.acknowledged_by,a.resolved_at,a.version,i.name AS item_name,i.unit
       FROM inventory_alerts a JOIN inventory_items i ON i.id=a.item_id WHERE a.id=?`,
      [id],
    );
    const existing = (existingRows as any[])[0];
    if (!existing) return res.status(404).json({ error: 'inventory_alert_not_found' });
    if (existing.resolved_at) return res.status(409).json({ error: 'inventory_alert_resolved' });
    return res.json({ alert: inventoryAlertView(existing) });
  } catch (error) { next(error); }
});

register('GET', '/api/inventory/movements', async (req, res, next) => {
  try {
    const raw = Number(req.query.limit || 100); if (!Number.isSafeInteger(raw) || raw < 1 || raw > 500) return res.status(400).json({ error: 'invalid_movement_limit' });
    const itemId = typeof req.query.itemId === 'string' ? req.query.itemId : '';
    if (itemId && !z.string().uuid().safeParse(itemId).success) return res.status(400).json({ error: 'invalid_inventory_id' });
    const rows = await db.rows(
      `SELECT m.id,m.item_id,m.delta_milli,m.before_milli,m.after_milli,m.reason,m.movement_type,m.order_id,m.created_by,m.created_at,i.name AS item_name,i.unit
       FROM inventory_movements m JOIN inventory_items i ON i.id=m.item_id ${itemId ? 'WHERE m.item_id=?' : ''} ORDER BY m.created_at DESC,m.id DESC LIMIT ${raw}`,
      itemId ? [itemId] : [],
    );
    return res.json({ movements: (rows as any[]).map((x) => ({ id: String(x.id), itemId: String(x.item_id), itemName: String(x.item_name), unit: String(x.unit), delta: fromMilli(Number(x.delta_milli)), before: fromMilli(Number(x.before_milli)), after: fromMilli(Number(x.after_milli)), reason: String(x.reason), type: String(x.movement_type), orderId: x.order_id ?? null, createdBy: String(x.created_by), createdAt: x.created_at })) });
  } catch (error) { next(error); }
});

register('GET', '/api/inventory/export.csv', async (req, res, next) => {
  try {
    const rows = await db.rows('SELECT name,sku,category,quantity,unit,reorder_level,cost_minor,cost_currency,supplier,active,updated_at FROM inventory_items ORDER BY name,id LIMIT 5000');
    const headings = ['name','sku','category','quantity','unit','reorder_level','cost_minor','cost_currency','supplier','active','updated_at'];
    const output = ['\ufeff' + headings.map(csv).join(','), ...(rows as any[]).map((row) => headings.map((key) => csv(row[key])).join(','))].join('\r\n');
    res.setHeader('Content-Disposition', 'attachment; filename="playpause-inventory.csv"');
    return res.type('text/csv; charset=utf-8').send(output);
  } catch (error) { next(error); }
});

register('POST', '/api/inventory', async (req, res, next) => {
  const parsed = itemSchema.safeParse(req.body); if (!parsed.success) return res.status(400).json({ error: 'invalid_inventory_item', details: parsed.error.issues.map((x) => x.message) });
  const key = parseKey(req, res); if (!key) return;
  const actor = req.actor; const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'inventory.create'); if (duplicate) return { response: duplicate, event: null };
      const id = randomUUID(); const quantity = quantityMilli(input.quantity); const reorder = input.reorderLevel ? quantityMilli(input.reorderLevel) : null;
      await connection.execute(
        `INSERT INTO inventory_items (id,name,unit,quantity,reorder_level,updated_by,category,sku,supplier,description,cost_minor,cost_currency,image_key)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, input.name, input.unit, fromMilli(quantity), reorder === null ? null : fromMilli(reorder), actor.id, textOrNull(input.category), textOrNull(input.sku), textOrNull(input.supplier), textOrNull(input.description), input.costMinor ?? null, input.costCurrency || 'EGP', input.imageKey ?? null],
      );
      if (quantity > 0) await connection.execute(
        `INSERT INTO inventory_movements (id,item_id,delta_milli,before_milli,after_milli,reason,idempotency_key,created_by,movement_type)
         VALUES (?,?,?,0,?,?,?,?, 'purchase')`,
        [randomUUID(), id, quantity, quantity, 'Initial stock', sha(`${key}:initial`), actor.id],
      );
      const response = { item: { id, name: input.name, unit: input.unit, quantity: fromMilli(quantity), reorderLevel: reorder === null ? null : fromMilli(reorder), active: true, version: 1, category: textOrNull(input.category), sku: textOrNull(input.sku), supplier: textOrNull(input.supplier), description: textOrNull(input.description), costMinor: input.costMinor ?? null, costCurrency: input.costCurrency || 'EGP', imageKey: input.imageKey ?? null } };
      await writeEvent(connection, actor.id, 'inventory', id, 'created', { id, name: input.name, quantity: fromMilli(quantity) });
      const event = true;
      await writeAudit(connection, actor.id, 'inventory.created', 'inventory_item', id, null, { name: input.name, unit: input.unit, quantity: fromMilli(quantity), sku: input.sku ?? null, supplier: input.supplier ?? null });
      await saveIdempotent(connection, key, actor.id, 'inventory.create', response);
      return { response, event };
    });
    return res.status(result.event ? 201 : 200).json(result.response);
  } catch (error: any) { if (error?.code === '23505') return res.status(409).json({ error: 'duplicate_inventory_item_or_sku' }); return next(error); }
});

register('PATCH', '/api/inventory/:id', async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  const parsed = z.object({
    name: z.string().trim().min(1).max(191), unit: z.string().trim().min(1).max(32), active: z.boolean(), expectedVersion: z.number().int().safe().min(1),
    category: label(191), sku: z.string().trim().min(1).max(100).nullable().optional(), supplier: label(191), description: label(1000),
    reorderLevel: quantityText.nullable().optional(), costMinor: z.number().int().safe().nonnegative().nullable().optional(), costCurrency: z.string().regex(/^[A-Z]{3}$/).optional(), imageKey: stableImageKey,
  }).strict().safeParse(req.body);
  if (!z.string().uuid().safeParse(id).success || !parsed.success) return res.status(400).json({ error: 'invalid_inventory_update' });
  const key = parseKey(req, res); if (!key) return;
  const actor = req.actor; const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'inventory.update'); if (duplicate) return { response: duplicate, event: null };
      const rows = await connection.rows('SELECT * FROM inventory_items WHERE id=? FOR UPDATE', [id]);
      const item = rows[0]; if (!item) throw Object.assign(new Error('Inventory item not found.'), { status: 404, code: 'inventory_not_found' });
      if (Number(item.version) !== input.expectedVersion) throw Object.assign(new Error('Inventory item changed on another device.'), { status: 409, code: 'inventory_version_conflict' });
      if (String(item.unit).trim().toLocaleLowerCase() !== input.unit.trim().toLocaleLowerCase()) {
        const uses = await connection.rows('SELECT 1 FROM inventory_recipe_lines WHERE inventory_item_id=? LIMIT 1', [id]);
        if (uses.length) throw Object.assign(new Error('This stock unit is used by saved recipes and cannot be changed. Create a new inventory item and reconfigure recipes.'), { status: 409, code: 'inventory_unit_in_use' });
      }
      const reorder = input.reorderLevel === undefined ? item.reorder_level : input.reorderLevel === null ? null : fromMilli(quantityMilli(input.reorderLevel));
      const category = input.category === undefined ? item.category : textOrNull(input.category);
      const sku = input.sku === undefined ? item.sku : textOrNull(input.sku);
      const supplier = input.supplier === undefined ? item.supplier : textOrNull(input.supplier);
      const description = input.description === undefined ? item.description : textOrNull(input.description);
      const costMinor = input.costMinor === undefined ? item.cost_minor : input.costMinor;
      const costCurrency = input.costCurrency || item.cost_currency || 'EGP';
      const imageKey = input.imageKey === undefined ? item.image_key : input.imageKey;
      await connection.execute(
        `UPDATE inventory_items SET name=?,unit=?,reorder_level=?,active=?,category=?,sku=?,supplier=?,description=?,cost_minor=?,cost_currency=?,image_key=?,version=version+1,updated_by=? WHERE id=?`,
        [input.name, input.unit, reorder, input.active, category, sku, supplier, description, costMinor, costCurrency, imageKey, actor.id, id],
      );
      const response = { id, version: input.expectedVersion + 1 };
      await writeEvent(connection, actor.id, 'inventory', id, 'updated', { ...response, name: input.name, active: input.active });
      const event = true;
      await writeAudit(connection, actor.id, 'inventory.updated', 'inventory_item', id, { name: item.name, unit: item.unit, category: item.category, sku: item.sku, supplier: item.supplier, costMinor: item.cost_minor, active: Boolean(item.active) }, { name: input.name, unit: input.unit, category, sku, supplier, costMinor, active: input.active });
      await saveIdempotent(connection, key, actor.id, 'inventory.update', response);
      return { response, event };
    });
    return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'inventory_update_failed', message: error.message }); if (error?.code === '23505') return res.status(409).json({ error: 'duplicate_inventory_sku' }); return next(error); }
});

register('POST', '/api/inventory/:id/movements', async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  const parsed = z.object({ delta: z.string().regex(/^-?\d{1,9}(?:\.\d{1,3})?$/), reason: z.string().trim().min(2).max(500), expectedVersion: z.number().int().safe().min(1), type: movementKind.default('adjustment') }).strict().safeParse(req.body);
  if (!z.string().uuid().safeParse(id).success || !parsed.success || quantityMilli(parsed.data.delta.replace('-', '')) === 0) return res.status(400).json({ error: 'invalid_inventory_movement' });
  const key = parseKey(req, res); if (!key) return;
  const actor = req.actor; const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'inventory.movement'); if (duplicate) return { response: duplicate, event: null };
      const rows = await connection.rows('SELECT * FROM inventory_items WHERE id=? FOR UPDATE', [id]);
      const item = rows[0]; if (!item || !item.active) throw Object.assign(new Error('Active inventory item was not found.'), { status: 404, code: 'inventory_not_found' });
      if (Number(item.version) !== input.expectedVersion) throw Object.assign(new Error('Inventory quantity changed on another device.'), { status: 409, code: 'inventory_version_conflict' });
      const before = Math.round(Number(item.quantity) * 1000); const amount = quantityMilli(input.delta.replace('-', '')); const change = input.delta.startsWith('-') ? -amount : amount; const after = before + change;
      if (after < 0 || !Number.isSafeInteger(after)) throw Object.assign(new Error('Inventory quantity cannot become negative or exceed the supported range.'), { status: 409, code: 'inventory_quantity_invalid' });
      await connection.execute(
        `INSERT INTO inventory_movements (id,item_id,delta_milli,before_milli,after_milli,reason,idempotency_key,created_by,movement_type)
         VALUES (?,?,?,?,?,?,?,?,?)`, [randomUUID(), id, change, before, after, input.reason, key, actor.id, input.type],
      );
      await connection.execute('UPDATE inventory_items SET quantity=?,version=version+1,updated_by=? WHERE id=? AND version=?', [fromMilli(after), actor.id, id, input.expectedVersion]);
      const response = { item: { id, name: item.name, unit: item.unit, quantity: fromMilli(after), version: input.expectedVersion + 1 } };
      await writeEvent(connection, actor.id, 'inventory', id, 'quantity_changed', { id, before: fromMilli(before), after: fromMilli(after), delta: fromMilli(change), unit: item.unit, type: input.type });
      const event = true;
      await writeAudit(connection, actor.id, `inventory.${input.type}`, 'inventory_item', id, { quantity: fromMilli(before) }, { quantity: fromMilli(after), delta: fromMilli(change), reason: input.reason });
      await saveIdempotent(connection, key, actor.id, 'inventory.movement', response);
      return { response, event };
    });
    return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'inventory_movement_failed', message: error.message }); return next(error); }
});

register('GET', '/api/inventory/recipes', async (req, res, next) => {
  try {
    const rows = await db.rows(
      `SELECT r.id,r.menu_item_id,r.version,r.waste_percent,r.active,r.created_at,m.name AS menu_item_name
       FROM inventory_recipes r JOIN menu_items m ON m.id=r.menu_item_id WHERE r.active=TRUE ORDER BY m.name,r.version DESC`,
    );
    const ids = (rows as any[]).map((x) => String(x.id));
    const lines = ids.length ? await db.rows(
      `SELECT rl.recipe_id,rl.inventory_item_id,rl.amount,rl.unit,rl.waste_percent,i.name AS item_name,i.unit AS item_unit
       FROM inventory_recipe_lines rl JOIN inventory_items i ON i.id=rl.inventory_item_id WHERE rl.recipe_id IN (${ids.map(() => '?').join(',')}) ORDER BY i.name`, ids,
    ) : [];
    const lineMap = new Map<string, any[]>();
    for (const line of lines as any[]) { const list = lineMap.get(String(line.recipe_id)) || []; list.push({ inventoryItemId: String(line.inventory_item_id), name: String(line.item_name), amount: String(line.amount), unit: String(line.unit), inventoryUnit: String(line.item_unit), wastePercent: Number(line.waste_percent) }); lineMap.set(String(line.recipe_id), list); }
    return res.json({ recipes: (rows as any[]).map((row) => ({ id: String(row.id), menuItemId: String(row.menu_item_id), menuItemName: String(row.menu_item_name), version: Number(row.version), wastePercent: Number(row.waste_percent), active: Boolean(row.active), createdAt: row.created_at, lines: lineMap.get(String(row.id)) || [] })) });
  } catch (error) { next(error); }
});

register('PUT', '/api/inventory/recipes/:menuItemId', async (req, res, next) => {
  const menuItemId = typeof req.params.menuItemId === 'string' ? req.params.menuItemId : '';
  const parsed = recipeSchema.safeParse(req.body); if (!z.string().uuid().safeParse(menuItemId).success || !parsed.success) return res.status(400).json({ error: 'invalid_recipe', details: parsed.success ? [] : parsed.error.issues.map((x) => x.message) });
  if (new Set(parsed.data.lines.map((line) => line.inventoryItemId)).size !== parsed.data.lines.length) return res.status(400).json({ error: 'duplicate_recipe_ingredient' });
  const key = parseKey(req, res); if (!key) return;
  const actor = req.actor; const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'inventory.recipe.update'); if (duplicate) return { response: duplicate, event: null };
      const menuRows = await connection.rows('SELECT id,name FROM menu_items WHERE id=? FOR UPDATE', [menuItemId]);
      if (!menuRows[0]) throw Object.assign(new Error('Menu item not found.'), { status: 404, code: 'menu_item_not_found' });
      const priorRows = await connection.rows('SELECT id,version FROM inventory_recipes WHERE menu_item_id=? AND active=TRUE ORDER BY version DESC LIMIT 1 FOR UPDATE', [menuItemId]);
      const prior = priorRows[0]; const priorVersion = prior ? Number(prior.version) : 0;
      if (priorVersion !== input.expectedVersion) throw Object.assign(new Error('Recipe changed on another device; refresh and review the saved version.'), { status: 409, code: 'recipe_version_conflict' });
      const itemIds = input.lines.map((line) => line.inventoryItemId).sort();
      const inventoryRows = await connection.rows(`SELECT id,name,unit,active FROM inventory_items WHERE id IN (${itemIds.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`, itemIds);
      const itemMap = new Map((inventoryRows as any[]).map((row) => [String(row.id), row]));
      for (const line of input.lines) {
        const item = itemMap.get(line.inventoryItemId);
        if (!item || !item.active) throw Object.assign(new Error('Choose an active inventory ingredient for every recipe line.'), { status: 400, code: 'recipe_ingredient_invalid' });
        if (!unitsCompatible(line.unit, String(item.unit))) throw Object.assign(new Error(`Recipe unit "${line.unit}" is not compatible with inventory unit "${item.unit}" for "${item.name}".`), { status: 400, code: 'recipe_unit_mismatch' });
      }
      if (prior) await connection.execute('UPDATE inventory_recipes SET active=FALSE WHERE id=?', [prior.id]);
      const id = randomUUID(); const version = priorVersion + 1;
      await connection.execute('INSERT INTO inventory_recipes (id,menu_item_id,version,waste_percent,active,created_by) VALUES (?,?,?,?,TRUE,?)', [id, menuItemId, version, input.wastePercent, actor.id]);
      for (const line of input.lines) await connection.execute(
        'INSERT INTO inventory_recipe_lines (id,recipe_id,inventory_item_id,amount,unit,waste_percent) VALUES (?,?,?,?,?,?)',
        [randomUUID(), id, line.inventoryItemId, line.amount, line.unit, line.wastePercent],
      );
      const response = { recipe: { id, menuItemId, menuItemName: String(menuRows[0].name), version, wastePercent: input.wastePercent, lines: input.lines.map((line) => ({ ...line, name: String(itemMap.get(line.inventoryItemId)?.name), inventoryUnit: String(itemMap.get(line.inventoryItemId)?.unit) })) } };
      await writeEvent(connection, actor.id, 'inventory', menuItemId, 'recipe_updated', { menuItemId, version, ingredientCount: input.lines.length }, ['management']);
      const event = true;
      await writeAudit(connection, actor.id, 'inventory.recipe_updated', 'menu_item', menuItemId, prior ? { version: priorVersion } : null, { version, wastePercent: input.wastePercent, lines: input.lines });
      await saveIdempotent(connection, key, actor.id, 'inventory.recipe.update', response);
      return { response, event };
    });
    return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'recipe_update_failed', message: error.message }); return next(error); }
});

register('GET', '/api/inventory/stocktakes', async (req, res, next) => {
  try {
    const rows = await db.rows(
      `SELECT s.id,s.status,s.notes,s.version,s.created_by,s.finalized_by,s.created_at,s.finalized_at,COUNT(l.id) AS line_count,
       SUM(CASE WHEN l.counted_milli IS NOT NULL THEN 1 ELSE 0 END) AS counted_count
       FROM inventory_stocktakes s LEFT JOIN inventory_stocktake_lines l ON l.stocktake_id=s.id
       GROUP BY s.id ORDER BY s.created_at DESC LIMIT 100`,
    );
    return res.json({ stocktakes: (rows as any[]).map((x) => ({ id: String(x.id), status: String(x.status), notes: x.notes, version: Number(x.version), createdBy: String(x.created_by), finalizedBy: x.finalized_by ?? null, createdAt: x.created_at, finalizedAt: x.finalized_at, lineCount: Number(x.line_count), countedCount: Number(x.counted_count || 0) })) });
  } catch (error) { next(error); }
});

register('GET', '/api/inventory/stocktakes/:id', async (req, res, next) => {
  try { const id = typeof req.params.id === 'string' ? req.params.id : ''; if (!z.string().uuid().safeParse(id).success) return res.status(400).json({ error: 'invalid_stocktake_id' }); const stocktake = await stocktakeView(db, id); if (!stocktake) return res.status(404).json({ error: 'stocktake_not_found' }); return res.json({ stocktake }); }
  catch (error) { next(error); }
});

register('POST', '/api/inventory/stocktakes', async (req, res, next) => {
  const notes = z.string().trim().max(1000).nullable().optional().safeParse(req.body?.notes); if (!notes.success) return res.status(400).json({ error: 'invalid_stocktake' });
  const key = parseKey(req, res); if (!key) return;
  const actor = req.actor;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection); const duplicate = await findIdempotent<any>(connection, key, actor.id, 'inventory.stocktake.create'); if (duplicate) return { response: duplicate, event: null };
      const items = await connection.rows('SELECT id,quantity,version FROM inventory_items WHERE active=TRUE ORDER BY id FOR UPDATE');
      const id = randomUUID(); await connection.execute('INSERT INTO inventory_stocktakes (id,status,notes,created_by) VALUES (?,\'draft\',?,?)', [id, notes.data || null, actor.id]);
      for (const item of items as any[]) await connection.execute('INSERT INTO inventory_stocktake_lines (id,stocktake_id,inventory_item_id,expected_milli,expected_version) VALUES (?,?,?,?,?)', [randomUUID(), id, item.id, Math.round(Number(item.quantity) * 1000), Number(item.version)]);
      const response = { stocktake: await stocktakeView(connection, id) };
      await writeEvent(connection, actor.id, 'inventory', id, 'stocktake_created', { id, lineCount: items.length }, ['management']);
      const event = true;
      await writeAudit(connection, actor.id, 'inventory.stocktake_created', 'stocktake', id, null, { notes: notes.data || null, lineCount: items.length });
      await saveIdempotent(connection, key, actor.id, 'inventory.stocktake.create', response); return { response, event };
    });
    return res.status(result.event ? 201 : 200).json(result.response);
  } catch (error) { next(error); }
});

register('PUT', '/api/inventory/stocktakes/:id/lines/:itemId', async (req, res, next) => {
  const stocktakeId = typeof req.params.id === 'string' ? req.params.id : ''; const itemId = typeof req.params.itemId === 'string' ? req.params.itemId : '';
  const parsed = z.object({ expectedVersion: z.number().int().safe().min(1), counted: quantityText, reason: z.string().trim().max(500).nullable().optional() }).strict().safeParse(req.body);
  if (!z.string().uuid().safeParse(stocktakeId).success || !z.string().uuid().safeParse(itemId).success || !parsed.success) return res.status(400).json({ error: 'invalid_stocktake_count' });
  const key = parseKey(req, res); if (!key) return;
  const actor = req.actor; const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection); const duplicate = await findIdempotent<any>(connection, key, actor.id, 'inventory.stocktake.count'); if (duplicate) return { response: duplicate, event: null };
      const headers = await connection.rows('SELECT * FROM inventory_stocktakes WHERE id=? FOR UPDATE', [stocktakeId]); const header = headers[0];
      if (!header || header.status !== 'draft') throw Object.assign(new Error('Only a draft stocktake can be edited.'), { status: 409, code: 'stocktake_not_editable' });
      if (Number(header.version) !== input.expectedVersion) throw Object.assign(new Error('Stocktake changed on another device; refresh before updating.'), { status: 409, code: 'stocktake_version_conflict' });
      const lines = await connection.rows('SELECT id FROM inventory_stocktake_lines WHERE stocktake_id=? AND inventory_item_id=? FOR UPDATE', [stocktakeId, itemId]);
      if (!lines[0]) throw Object.assign(new Error('This inventory item is not part of the stocktake.'), { status: 404, code: 'stocktake_line_not_found' });
      const counted = quantityMilli(input.counted);
      await connection.execute('UPDATE inventory_stocktake_lines SET counted_milli=?,reason=? WHERE stocktake_id=? AND inventory_item_id=?', [counted, textOrNull(input.reason), stocktakeId, itemId]);
      await connection.execute('UPDATE inventory_stocktakes SET version=version+1 WHERE id=?', [stocktakeId]);
      const response = { id: stocktakeId, version: input.expectedVersion + 1, inventoryItemId: itemId, counted: fromMilli(counted) };
      await writeEvent(connection, actor.id, 'inventory', stocktakeId, 'stocktake_counted', { id: stocktakeId, inventoryItemId: itemId, counted: fromMilli(counted), version: input.expectedVersion + 1 }, ['management']);
      const event = true;
      await writeAudit(connection, actor.id, 'inventory.stocktake_counted', 'stocktake', stocktakeId, null, { inventoryItemId: itemId, counted: fromMilli(counted), reason: textOrNull(input.reason) });
      await saveIdempotent(connection, key, actor.id, 'inventory.stocktake.count', response); return { response, event };
    });
    return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'stocktake_count_failed', message: error.message }); return next(error); }
});

register('POST', '/api/inventory/stocktakes/:id/finalize', async (req, res, next) => {
  const stocktakeId = typeof req.params.id === 'string' ? req.params.id : ''; const expectedVersion = req.body?.expectedVersion;
  if (!z.string().uuid().safeParse(stocktakeId).success || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return res.status(400).json({ error: 'invalid_stocktake_finalize' });
  const key = parseKey(req, res); if (!key) return;
  const actor = req.actor;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection); const duplicate = await findIdempotent<any>(connection, key, actor.id, 'inventory.stocktake.finalize'); if (duplicate) return { response: duplicate, events: [] };
      const headers = await connection.rows('SELECT * FROM inventory_stocktakes WHERE id=? FOR UPDATE', [stocktakeId]); const header = headers[0];
      if (!header || header.status !== 'draft') throw Object.assign(new Error('Only a draft stocktake can be finalized.'), { status: 409, code: 'stocktake_not_editable' });
      if (Number(header.version) !== expectedVersion) throw Object.assign(new Error('Stocktake changed on another device; refresh and review it before finalizing.'), { status: 409, code: 'stocktake_version_conflict' });
      const lines = await connection.rows('SELECT * FROM inventory_stocktake_lines WHERE stocktake_id=? ORDER BY inventory_item_id FOR UPDATE', [stocktakeId]);
      if (!lines.length || (lines as any[]).some((line) => line.counted_milli == null)) throw Object.assign(new Error('Count every stocktake line before finalizing.'), { status: 409, code: 'stocktake_incomplete' });
      const events: void[] = [];
      for (const line of lines as any[]) {
        const items = await connection.rows('SELECT id,name,unit,quantity,version FROM inventory_items WHERE id=? FOR UPDATE', [line.inventory_item_id]); const item = items[0];
        if (!item) throw Object.assign(new Error('A stocktake item no longer exists.'), { status: 409, code: 'stocktake_item_missing' });
        if (Number(item.version) !== Number(line.expected_version)) throw Object.assign(new Error(`"${item.name}" changed after this stocktake began; refresh and recount before finalizing.`), { status: 409, code: 'stocktake_inventory_conflict' });
        const before = Math.round(Number(item.quantity) * 1000); const counted = Number(line.counted_milli); const delta = counted - before;
        if (delta && String(line.reason || '').trim().length < 2) throw Object.assign(new Error(`Enter a reason for the stock variance on "${item.name}".`), { status: 400, code: 'stocktake_reason_required' });
        if (!Number.isSafeInteger(counted) || counted < 0) throw Object.assign(new Error('A counted quantity is invalid.'), { status: 400, code: 'stocktake_count_invalid' });
        if (delta) {
          const movementKey = sha(`stocktake:${stocktakeId}:${item.id}`);
          await connection.execute(
            `INSERT INTO inventory_movements (id,item_id,delta_milli,before_milli,after_milli,reason,idempotency_key,created_by,movement_type)
             VALUES (?,?,?,?,?,?,?,?, 'stocktake')`,
            [randomUUID(), item.id, delta, before, counted, String(line.reason).trim(), movementKey, actor.id],
          );
          await connection.execute('UPDATE inventory_items SET quantity=?,version=version+1,updated_by=? WHERE id=? AND version=?', [fromMilli(counted), actor.id, item.id, Number(item.version)]);
          events.push(await writeEvent(connection, actor.id, 'inventory', String(item.id), 'stocktake_adjustment', { stocktakeId, itemId: String(item.id), before: fromMilli(before), after: fromMilli(counted), delta: fromMilli(delta), unit: item.unit }, ['management']));
          await writeAudit(connection, actor.id, 'inventory.stocktake_adjustment', 'inventory_item', String(item.id), { quantity: fromMilli(before) }, { quantity: fromMilli(counted), stocktakeId, reason: String(line.reason).trim() });
        }
      }
      await connection.execute('UPDATE inventory_stocktakes SET status=\'finalized\',finalized_by=?,finalized_at=now(),version=version+1 WHERE id=?', [actor.id, stocktakeId]);
      const response = { stocktake: await stocktakeView(connection, stocktakeId) };
      events.push(await writeEvent(connection, actor.id, 'inventory', stocktakeId, 'stocktake_finalized', { id: stocktakeId, lineCount: (lines as any[]).length }, ['management']));
      await writeAudit(connection, actor.id, 'inventory.stocktake_finalized', 'stocktake', stocktakeId, { status: 'draft' }, { status: 'finalized', lineCount: (lines as any[]).length });
      await saveIdempotent(connection, key, actor.id, 'inventory.stocktake.finalize', response); return { response, events };
    });
    return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'stocktake_finalize_failed', message: error.message }); return next(error); }
});
