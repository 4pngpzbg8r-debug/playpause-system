import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { rows, first, execute, fromJson, withTransaction as hostedTransaction, type TxConnection } from '@/server/db.server';
import { calculateCafeCharges } from '@/server/domain/cafeFinancials';
import {
  HttpError, json, readJson, requireUser as authenticate, requiredIdempotencyKey as requestKey,
  lockAppState as hostedLock, findIdempotent as hostedFind, saveIdempotent as hostedSave,
  writeAudit as hostedAudit, writeEvent as hostedEvent, type AppUser, type Role,
} from '@/server/http.server';
import type { ApiRoute } from './router.server';

export const routes: ApiRoute[] = [];

// A module-local compatibility boundary keeps the legacy route control flow,
// error bodies, lock sequence and response status codes intact. No Express or
// MySQL runtime is used: every operation below runs on the hosted connection.
type RowDataPacket = Record<string, any>;
interface PoolConnection {
  native: TxConnection;
  execute<T = any>(statement: string, values?: unknown[]): Promise<[T]>;
  query<T = any>(statement: string, values?: unknown[]): Promise<[T]>;
}
function adapt(native: TxConnection): PoolConnection {
  const query = async <T = any>(statement: string, values: unknown[] = []): Promise<[T]> => {
    // PostgreSQL cannot lock an aggregate. Lock the source rows first, in a
    // deterministic order. The caller already holds the global app-state lock.
    if (statement === 'SELECT COALESCE(MAX(sort_order),0)+1 AS next_order FROM cafe_tables FOR UPDATE') {
      await native.rows('SELECT id FROM cafe_tables ORDER BY id FOR UPDATE');
      statement = 'SELECT COALESCE(MAX(sort_order),0)+1 AS next_order FROM cafe_tables';
    }
    const result = await native.rows(statement.replace(/CURRENT_TIMESTAMP\(3\)/g, 'CURRENT_TIMESTAMP'), values);
    if (statement.startsWith('INSERT INTO cafe_tables ')) {
      return [{ insertId: result[0]?.id } as T];
    }
    return [result as unknown as T];
  };
  return {
    native,
    query,
    execute: <T = any>(statement: string, values?: unknown[]) => query<T>(
      statement.startsWith('INSERT INTO cafe_tables ') ? `${statement} RETURNING id` : statement, values,
    ),
  };
}
const pool = adapt({ rows, first, execute });
const withTransaction = <T>(work: (connection: PoolConnection) => Promise<T>) =>
  hostedTransaction((tx) => work(adapt(tx)));
const lockAppState = (connection: PoolConnection) => hostedLock(connection.native);
const findIdempotent = <T>(connection: PoolConnection, key: string, actor: string, operation: string) =>
  hostedFind<T>(connection.native, key, actor, operation);
const saveIdempotent = (connection: PoolConnection, key: string, actor: string, operation: string, response: unknown) =>
  hostedSave(connection.native, key, actor, operation, response);
const writeAudit = (connection: PoolConnection, actor: string, action: string, entity: string, id: string, before: unknown = null, after: unknown = null) =>
  hostedAudit(connection.native, actor, action, entity, id, before, after);
async function writeEvent(connection: PoolConnection, actor: string, entity: string, id: string, action: string, payload: unknown, audience?: Role[]) {
  await hostedEvent(connection.native, actor, entity, id, action, payload, audience);
  // The original uses a committed event's presence to distinguish 201 from an
  // idempotent 200. Realtime delivery itself belongs to database publications.
  return { recorded: true };
}
function publishCommittedEvent(_event: unknown): void { /* Recorded transactionally by writeEvent. */ }
interface LegacyRequest {
  params: Record<string, string>;
  query: Record<string, string>;
  body: any;
  actor: AppUser;
  request: Request;
}
interface LegacyResponse {
  status(code: number): LegacyResponse;
  json(body: unknown): Response;
}
const requireUser = (roles: Role[]) => roles;
const userOf = (request: LegacyRequest) => request.actor;
const requiredIdempotencyKey = (request: LegacyRequest) => requestKey(request.request);
function nextError(error: any): never {
  if (error instanceof HttpError) throw error;
  if (error?.status) throw new HttpError(error.status, error.code || 'internal_error', error.message);
  throw error;
}
function register(method: string, pattern: string, roles: Role[], handler: (req: LegacyRequest, res: LegacyResponse, next: typeof nextError) => Promise<unknown>) {
  routes.push({ method, pattern, handler: async ({ request, params }) => {
    const actor = await authenticate(request, roles);
    const req: LegacyRequest = {
      params, query: Object.fromEntries(new URL(request.url).searchParams),
      body: request.body === null ? {} : await readJson(request), actor, request,
    };
    let status = 200;
    let response: Response | undefined;
    const res: LegacyResponse = {
      status(code) { status = code; return res; },
      json(body) { response = json(body, status); return response; },
    };
    await handler(req, res, nextError);
    if (!response) throw new Error('Café route completed without a response.');
    return response;
  } });
}
const cafeRouter = {
  get: (pattern: string, roles: Role[], handler: Parameters<typeof register>[3]) => register('GET', pattern, roles, handler),
  post: (pattern: string, roles: Role[], handler: Parameters<typeof register>[3]) => register('POST', pattern, roles, handler),
  patch: (pattern: string, roles: Role[], handler: Parameters<typeof register>[3]) => register('PATCH', pattern, roles, handler),
};


const orderLineSchema = z.object({
  menuItemId: z.string().uuid(),
  quantity: z.number().int().min(1).max(30),
  variant: z.string().trim().min(1).max(191).nullable().optional(),
  addons: z.array(z.string().trim().min(1).max(191)).max(20).default([]),
  notes: z.string().trim().max(500).nullable().optional(),
}).strict();

const orderSchema = z.object({
  items: z.array(orderLineSchema).min(1).max(40),
  stationLabel: z.string().trim().max(64).nullable().optional(),
  tableId: z.number().int().min(1).max(65535).nullable().optional(),
  version: z.number().int().min(1).optional(),
}).strict();

const orderItemsUpdateSchema = z.object({
  items: z.array(orderLineSchema).min(1).max(40),
  version: z.number().int().min(1),
}).strict();


const scale = 1000;
const decimal = (milli: number) => (milli / scale).toFixed(3);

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

function convertAmount(amount: number, fromUnit: string, toUnit: string) {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const from = normalizedUnit(fromUnit); const to = normalizedUnit(toUnit);
  if (from.family !== to.family) return null;
  return amount * from.base / to.base;
}

function safeMilli(amount: number) {
  const value = Math.round(amount * scale);
  if (!Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}

async function snapshotRecipe(connection: PoolConnection, menuItemId: string) {
  const [recipes] = await connection.execute<RowDataPacket[]>(
    'SELECT id,version,waste_percent FROM inventory_recipes WHERE menu_item_id=? AND active=TRUE ORDER BY version DESC LIMIT 1 FOR UPDATE',
    [menuItemId],
  );
  const recipe = recipes[0];
  if (!recipe) return null;
  const [lines] = await connection.execute<RowDataPacket[]>(
    `SELECT rl.inventory_item_id,rl.amount,rl.unit,rl.waste_percent,i.name AS item_name,i.unit AS item_unit,i.active
     FROM inventory_recipe_lines rl JOIN inventory_items i ON i.id=rl.inventory_item_id
     WHERE rl.recipe_id=? ORDER BY rl.inventory_item_id,rl.id`, [recipe.id],
  );
  if (!lines.length) throw Object.assign(new Error('The active menu recipe has no ingredients.'), { status: 409, code: 'empty_recipe' });
  const ingredients = lines.map((row) => {
    if (!row.active) throw Object.assign(new Error(`Inventory ingredient "${row.item_name}" is inactive.`), { status: 409, code: 'recipe_ingredient_inactive' });
    const amount = Number(row.amount);
    const converted = convertAmount(amount, String(row.unit), String(row.item_unit));
    const amountMilli = converted === null ? null : safeMilli(converted);
    if (amountMilli === null) throw Object.assign(new Error(`Recipe unit "${row.unit}" is not compatible with the inventory unit "${row.item_unit}" for "${row.item_name}".`), { status: 409, code: 'recipe_unit_mismatch' });
    return {
      inventoryItemId: String(row.inventory_item_id),
      name: String(row.item_name),
      stockUnit: String(row.item_unit),
      amountMilli,
      recipeUnit: String(row.unit),
      wastePercent: Math.min(100, Number(recipe.waste_percent) + Number(row.waste_percent)),
    };
  });
  return { id: String(recipe.id), version: Number(recipe.version), wastePercent: Number(recipe.waste_percent), ingredients };
}

async function consumeOrderRecipes(connection: PoolConnection, orderId: string, actorId: string) {
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT id,quantity,recipe_snapshot_json,recipe_deducted_at FROM cafe_order_items WHERE order_id=? ORDER BY id FOR UPDATE', [orderId],
  );
  const perLine = new Map<string, Array<{ inventoryItemId: string; name: string; stockUnit: string; amountMilli: number; orderLineId: string }>>();
  const totals = new Map<string, { inventoryItemId: string; name: string; stockUnit: string; amountMilli: number; orderLineIds: string[] }>();
  for (const row of rows) {
    if (row.recipe_deducted_at || row.recipe_snapshot_json == null) continue;
    let snapshot: any;
    try { snapshot = typeof row.recipe_snapshot_json === 'string' ? JSON.parse(row.recipe_snapshot_json) : row.recipe_snapshot_json; }
    catch { throw Object.assign(new Error('Saved recipe snapshot is unreadable; settlement was not completed.'), { status: 409, code: 'recipe_snapshot_invalid' }); }
    if (!snapshot || !Array.isArray(snapshot.ingredients)) throw Object.assign(new Error('Saved recipe snapshot is incomplete; settlement was not completed.'), { status: 409, code: 'recipe_snapshot_invalid' });
    const quantity = Number(row.quantity);
    for (const ingredient of snapshot.ingredients) {
      const perServing = Number(ingredient.amountMilli); const waste = Number(ingredient.wastePercent || 0);
      if (!ingredient.inventoryItemId || !Number.isSafeInteger(perServing) || perServing <= 0 || !Number.isFinite(waste) || waste < 0 || waste > 100) throw Object.assign(new Error('Saved recipe quantity is invalid; settlement was not completed.'), { status: 409, code: 'recipe_snapshot_invalid' });
      const amountMilli = Math.round(perServing * quantity * (100 + waste) / 100);
      if (!Number.isSafeInteger(amountMilli) || amountMilli <= 0) throw Object.assign(new Error('Recipe consumption exceeds the supported quantity range.'), { status: 409, code: 'recipe_quantity_invalid' });
      const itemId = String(ingredient.inventoryItemId);
      const aggregate = totals.get(itemId) || { inventoryItemId: itemId, name: String(ingredient.name), stockUnit: String(ingredient.stockUnit), amountMilli: 0, orderLineIds: [] };
      if (aggregate.stockUnit !== String(ingredient.stockUnit)) throw Object.assign(new Error('The order contains incompatible historical units for one ingredient.'), { status: 409, code: 'recipe_unit_mismatch' });
      aggregate.amountMilli += amountMilli; aggregate.orderLineIds.push(String(row.id)); totals.set(itemId, aggregate);
      const list = perLine.get(String(row.id)) || [];
      list.push({ inventoryItemId: itemId, name: String(ingredient.name), stockUnit: String(ingredient.stockUnit), amountMilli, orderLineId: String(row.id) });
      perLine.set(String(row.id), list);
    }
  }

  if (!totals.size) return [];
  const itemIds = [...totals.keys()].sort();
  const [items] = await connection.execute<RowDataPacket[]>(
    `SELECT id,name,unit,quantity,version,active FROM inventory_items WHERE id IN (${itemIds.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`, itemIds,
  );
  const itemMap = new Map((items as any[]).map((item) => [String(item.id), item]));
  const events = [];
  for (const itemId of itemIds) {
    const item = itemMap.get(itemId); const consumption = totals.get(itemId)!;
    if (!item || !item.active) throw Object.assign(new Error(`Recipe ingredient "${consumption.name}" is no longer active.`), { status: 409, code: 'recipe_ingredient_inactive' });
    if (normalizedUnit(String(item.unit)).family !== normalizedUnit(consumption.stockUnit).family
      || normalizedUnit(String(item.unit)).base !== normalizedUnit(consumption.stockUnit).base
      || normalizedUnit(String(item.unit)).family.startsWith('custom:') && String(item.unit).trim().toLocaleLowerCase() !== consumption.stockUnit.trim().toLocaleLowerCase()) {
      throw Object.assign(new Error(`The stock unit for "${item.name}" changed after the order recipe was recorded.`), { status: 409, code: 'recipe_unit_changed' });
    }
    const before = Math.round(Number(item.quantity) * scale); const after = before - consumption.amountMilli;
    if (!Number.isSafeInteger(after) || after < 0) throw Object.assign(new Error(`Insufficient stock for "${item.name}". Required ${decimal(consumption.amountMilli)} ${item.unit}; available ${decimal(before)} ${item.unit}.`), { status: 409, code: 'insufficient_inventory_stock' });
    const movementKey = createHash('sha256').update(`cafe-order:${orderId}:inventory:${itemId}`).digest('hex');
    await connection.execute(
      `INSERT INTO inventory_movements (id,item_id,delta_milli,before_milli,after_milli,reason,idempotency_key,created_by,movement_type,order_id)
       VALUES (?,?,?,?,?,?,?,?, 'sale', ?)`,
      [randomUUID(), itemId, -consumption.amountMilli, before, after, `Recipe consumption for Café order ${orderId}`, movementKey, actorId, orderId],
    );
    await connection.execute('UPDATE inventory_items SET quantity=?,version=version+1,updated_by=? WHERE id=? AND version=?', [decimal(after), actorId, itemId, Number(item.version)]);
    events.push(await writeEvent(connection, actorId, 'inventory', itemId, 'order_consumption', { itemId, orderId, before: decimal(before), after: decimal(after), delta: decimal(-consumption.amountMilli), unit: item.unit }, ['management']));
    await writeAudit(connection, actorId, 'inventory.order_consumption', 'inventory_item', itemId, { quantity: decimal(before) }, { quantity: decimal(after), orderId, movementType: 'sale' });
  }
  for (const lineId of perLine.keys()) await connection.execute('UPDATE cafe_order_items SET recipe_deducted_at=CURRENT_TIMESTAMP(3) WHERE id=? AND recipe_deducted_at IS NULL', [lineId]);
  return events;
}

const cafeUser = requireUser(['management', 'cafe_cashier']);
const manager = requireUser(['management']);
const UUID = zodUuid();
function zodUuid() { return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i; }
function idempotencyForPayment(key: string, action: string) { return createHash('sha256').update(`${key}:${action}`).digest('hex'); }
const transitions: Record<string, string[]> = { open: ['sent', 'cancelled'], sent: ['preparing', 'cancelled'], preparing: ['ready'], ready: ['served'], served: ['cancelled'] };
const cafeSettingsSchema = z.object({
  expectedVersion: z.number().int().min(1),
  serviceChargeEnabled: z.boolean(),
  serviceChargeRateBps: z.number().int().min(0).max(10_000),
  vatEnabled: z.boolean(),
  vatRateBps: z.number().int().min(0).max(10_000),
}).strict();
function cafeSettingsPayload(row: RowDataPacket) {
  return {
    serviceChargeEnabled: Boolean(row.service_charge_enabled),
    serviceChargeRateBps: Number(row.service_charge_rate_bps),
    vatEnabled: Boolean(row.vat_enabled),
    vatRateBps: Number(row.vat_rate_bps),
    version: Number(row.version),
    updatedAt: row.updated_at,
  };
}
function appliedRate(enabled: boolean, rateBps: number) { return enabled ? rateBps : 0; }

cafeRouter.patch('/api/cafe/settings', manager, async (req, res, next) => {
  const parsed = cafeSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_cafe_settings' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.settings.update');
      if (duplicate) return { response: duplicate, event: null };
      const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_settings WHERE id=1 FOR UPDATE');
      const current = rows[0];
      if (!current) throw Object.assign(new Error('Café settings are not initialized; apply the café financial migration.'), { status: 503, code: 'cafe_settings_unavailable' });
      if (Number(current.version) !== parsed.data.expectedVersion) throw Object.assign(new Error('Café financial settings changed on another device; refresh before saving.'), { status: 409, code: 'cafe_settings_version_conflict' });
      await connection.execute(
        'UPDATE cafe_settings SET service_charge_enabled=?,service_charge_rate_bps=?,vat_enabled=?,vat_rate_bps=?,version=version+1,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=1',
        [parsed.data.serviceChargeEnabled, parsed.data.serviceChargeRateBps, parsed.data.vatEnabled, parsed.data.vatRateBps, actor.id],
      );
      const [updated] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_settings WHERE id=1');
      const settings = cafeSettingsPayload(updated[0]);
      const response = { settings };
      const event = await writeEvent(connection, actor.id, 'cafe_settings', '1', 'updated', settings, ['management', 'cafe_cashier']);
      await writeAudit(connection, actor.id, 'cafe.settings_updated', 'cafe_settings', '1', cafeSettingsPayload(current), settings);
      await saveIdempotent(connection, key, actor.id, 'cafe.settings.update', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'cafe_settings_update_failed', message: error.message });
    return next(error);
  }
});

async function openCafeShift(connection: PoolConnection) {
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT id,currency FROM shifts WHERE area=\'cafe\' AND status=\'open\' ORDER BY opened_at DESC LIMIT 1 FOR UPDATE');
  return rows[0] ? { id: String(rows[0].id), currency: String(rows[0].currency) } : undefined;
}
async function currentCafeRates(connection: PoolConnection) {
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT service_charge_enabled,service_charge_rate_bps,vat_enabled,vat_rate_bps FROM cafe_settings WHERE id=1 FOR UPDATE');
  const settings = rows[0];
  if (!settings) throw Object.assign(new Error('Café financial settings are not initialized.'), { status: 503, code: 'cafe_settings_unavailable' });
  return {
    serviceChargeRateBps: appliedRate(Boolean(settings.service_charge_enabled), Number(settings.service_charge_rate_bps)),
    vatRateBps: appliedRate(Boolean(settings.vat_enabled), Number(settings.vat_rate_bps)),
  };
}
function orderCharges(subtotalMinor: number, discountMinor: number, serviceChargeRateBps: number, vatRateBps: number) {
  try { return calculateCafeCharges({ subtotalMinor, discountMinor, serviceChargeRateBps, vatRateBps }); }
  catch (error) {
    if (error instanceof RangeError) throw Object.assign(new Error(error.message), { status: 400, code: 'money_range' });
    throw error;
  }
}
function decodeOptions(value: unknown): Array<{ name: string; priceMinor: number }> {
  const rows = fromJson<any[]>(value, []);
  if (!Array.isArray(rows)) return [];
  return rows.filter((x) => x && typeof x.name === 'string' && Number.isSafeInteger(Number(x.priceMinor)) && Number(x.priceMinor) >= 0).map((x) => ({ name: String(x.name), priceMinor: Number(x.priceMinor) }));
}
async function buildLines(connection: PoolConnection, items: Array<{ menuItemId: string; quantity: number; variant?: string | null; addons: string[]; notes?: string | null }>) {
  const output: Array<{ id: string; menuItemId: string; name: string; category: string; quantity: number; unitMinor: number; lineMinor: number; currency: string; modifiers: unknown[]; notes: string | null; recipeSnapshot: unknown | null }> = [];
  for (const input of items) {
    const [rows] = await connection.execute<RowDataPacket[]>(
      'SELECT i.id,i.category_id,i.name,i.price_minor,i.currency,i.variants_json,i.addons_json,i.active,c.name AS category_name FROM menu_items i JOIN menu_categories c ON c.id=i.category_id WHERE i.id=? LIMIT 1 FOR UPDATE', [input.menuItemId],
    );
    const item = rows[0];
    if (!item || !item.active) throw Object.assign(new Error('Menu item is unavailable; refresh the menu before submitting this order.'), { status: 409, code: 'menu_item_unavailable' });
    const variants = decodeOptions(item.variants_json); const addons = decodeOptions(item.addons_json);
    let total = Number(item.price_minor);
    const selections: unknown[] = [];
    if (input.variant) {
      const choice = variants.find((x) => x.name === input.variant);
      if (!choice) throw Object.assign(new Error('Selected size or variant is not available.'), { status: 400, code: 'invalid_variant' });
      total += choice.priceMinor; selections.push({ type: 'variant', name: choice.name, priceMinor: choice.priceMinor });
    } else if (variants.length) throw Object.assign(new Error('Select a required menu size or variant.'), { status: 400, code: 'variant_required' });
    const uniqueAddons = [...new Set(input.addons)];
    if (uniqueAddons.length !== input.addons.length) throw Object.assign(new Error('An add-on was selected more than once.'), { status: 400, code: 'duplicate_addon' });
    for (const requested of uniqueAddons) {
      const choice = addons.find((x) => x.name === requested);
      if (!choice) throw Object.assign(new Error('Selected add-on is not available.'), { status: 400, code: 'invalid_addon' });
      total += choice.priceMinor; selections.push({ type: 'addon', name: choice.name, priceMinor: choice.priceMinor });
    }
    const lineMinor = total * input.quantity;
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(lineMinor)) throw Object.assign(new Error('Order amount exceeds the supported money range.'), { status: 400, code: 'money_range' });
    const recipeSnapshot = await snapshotRecipe(connection, String(item.id));
    output.push({ id: randomUUID(), menuItemId: item.id, name: item.name, category: item.category_name, quantity: input.quantity, unitMinor: total, lineMinor, currency: String(item.currency), modifiers: selections, notes: input.notes?.trim() || null, recipeSnapshot });
  }
  return output;
}
async function orderView(connection: PoolConnection, orderId: string) {
  const [orders] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_orders WHERE id=?', [orderId]);
  const order = orders[0]; if (!order) return null;
  const [items] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_order_items WHERE order_id=? ORDER BY created_at,id', [orderId]);
  return {
    id: order.id, tableId: order.table_id == null ? null : Number(order.table_id), stationLabel: order.station_label, status: order.status,
    subtotalMinor: Number(order.subtotal_minor), discountMinor: Number(order.discount_minor),
    serviceChargeRateBps: Number(order.service_charge_rate_bps || 0), serviceChargeMinor: Number(order.service_charge_minor || 0),
    vatRateBps: Number(order.vat_rate_bps || 0), vatMinor: Number(order.vat_minor || 0),
    totalMinor: Number(order.total_minor), paidMinor: Number(order.paid_minor), dueMinor: Number(order.total_minor) - Number(order.paid_minor),
    currency: order.currency, paymentMethod: order.payment_method, shiftId: order.shift_id, version: Number(order.version),
    createdAt: order.created_at, invoiceNumber: order.invoice_number ?? null, settledAt: order.settled_at ?? null, receiptSnapshot: fromJson(order.receipt_snapshot_json, null),
    items: items.map((x: any) => ({ id: x.id, menuItemId: x.menu_item_id, name: x.name_snapshot, category: x.category_snapshot, quantity: Number(x.quantity), unitMinor: Number(x.unit_minor), lineMinor: Number(x.line_minor), modifiers: fromJson(x.modifiers_snapshot, []), notes: x.notes })),
  };
}

async function buildReceiptSnapshot(connection: PoolConnection, orderId: string, invoiceNumber: string) {
  const order = await orderView(connection, orderId);
  if (!order) throw new Error('Settled Café order was not found while creating its receipt.');
  const [payments] = await connection.execute<RowDataPacket[]>(
    'SELECT kind,amount_minor,currency,method,shift_id,created_at,created_by FROM payments WHERE business_type=\'cafe_order\' AND business_id=? ORDER BY created_at,id', [orderId],
  );
  const lastPayment = (payments as any[]).at(-1);
  let cashierName = '—';
  if (lastPayment?.created_by) {
    const [cashierRows] = await connection.execute<RowDataPacket[]>('SELECT display_name FROM app_users WHERE id=?', [lastPayment.created_by]);
    cashierName = String(cashierRows[0]?.display_name || '—');
  }
  return {
    schemaVersion: 1, brand: 'PLAYPAUSE', invoiceNumber, orderId, issuedAt: order.settledAt,
    stationLabel: order.stationLabel, tableLabel: order.stationLabel, cashierName, shiftId: order.shiftId,
    paymentMethod: order.paymentMethod, createdAt: order.createdAt, currency: order.currency,
    subtotalMinor: order.subtotalMinor, discountMinor: order.discountMinor,
    serviceChargeRateBps: order.serviceChargeRateBps, serviceChargeMinor: order.serviceChargeMinor,
    vatRateBps: order.vatRateBps, vatMinor: order.vatMinor, totalMinor: order.totalMinor,
    paidMinor: order.paidMinor, dueMinor: order.dueMinor, items: order.items,
    payments: (payments as any[]).map((payment) => ({ kind: String(payment.kind), amountMinor: Number(payment.amount_minor), currency: String(payment.currency), method: String(payment.method), shiftId: payment.shift_id ?? null, createdAt: payment.created_at, createdBy: String(payment.created_by) })),
  };
}

const occupiedTableStates = ['open', 'sent', 'preparing', 'ready', 'served'];
cafeRouter.get('/api/cafe/tables', cafeUser, async (req, res, next) => {
  try {
    const user = userOf(req);
    const [tables] = await pool.execute<RowDataPacket[]>(
      `SELECT id,label,sort_order,active,version,created_at,updated_at FROM cafe_tables ${user.role === 'management' ? '' : 'WHERE active=TRUE'} ORDER BY sort_order,id LIMIT 500`,
    );
    const activeStatesSql = occupiedTableStates.map(() => '?').join(',');
    const ids = (tables as any[]).map((table) => Number(table.id));
    const [orders] = ids.length ? await pool.execute<RowDataPacket[]>(
      `SELECT id,table_id,status,total_minor,paid_minor,currency,created_at FROM cafe_orders WHERE table_id IN (${ids.map(() => '?').join(',')}) AND status IN (${activeStatesSql}) ORDER BY created_at DESC,id DESC`, [...ids, ...occupiedTableStates],
    ) : [[] as RowDataPacket[]];
    const orderByTable = new Map<number, any>();
    for (const order of orders as any[]) if (!orderByTable.has(Number(order.table_id))) orderByTable.set(Number(order.table_id), order);
    return res.json({ tables: (tables as any[]).map((table) => {
      const order = orderByTable.get(Number(table.id));
      return { id: Number(table.id), label: String(table.label), sortOrder: Number(table.sort_order), active: Boolean(table.active), version: Number(table.version), status: order ? 'occupied' : 'free', activeOrderId: order ? String(order.id) : null, orderStatus: order?.status ?? null, orderTotalMinor: order ? Number(order.total_minor) : null, orderDueMinor: order ? Number(order.total_minor) - Number(order.paid_minor) : null, currency: order?.currency ?? null, createdAt: table.created_at, updatedAt: table.updated_at };
    }) });
  } catch (error) { next(error); }
});

cafeRouter.post('/api/cafe/tables', manager, async (req, res, next) => {
  const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
  if (!label || label.length > 48 || /[\u0000-\u001f\u007f]/.test(label)) return res.status(400).json({ error: 'invalid_table_label' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection); const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.table.create');
      if (duplicate) return { response: duplicate, event: null };
      const [orderRows] = await connection.query<RowDataPacket[]>('SELECT COALESCE(MAX(sort_order),0)+1 AS next_order FROM cafe_tables FOR UPDATE');
      const [insert] = await connection.execute<any>('INSERT INTO cafe_tables (label,sort_order,active,created_by,updated_by) VALUES (?,?,TRUE,?,?)', [label, Number((orderRows as any[])[0].next_order), actor.id, actor.id]);
      const id = Number(insert.insertId); const response = { table: { id, label, sortOrder: Number((orderRows as any[])[0].next_order), active: true, version: 1, status: 'free', activeOrderId: null } };
      const event = await writeEvent(connection, actor.id, 'cafe_table', String(id), 'created', response.table, ['management', 'cafe_cashier']);
      await writeAudit(connection, actor.id, 'cafe.table_created', 'cafe_table', String(id), null, response.table);
      await saveIdempotent(connection, key, actor.id, 'cafe.table.create', response); return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event); return res.status(result.event ? 201 : 200).json(result.response);
  } catch (error: any) { if (error?.code === '23505') return res.status(409).json({ error: 'duplicate_table_label' }); return next(error); }
});

cafeRouter.patch('/api/cafe/tables/:id', manager, async (req, res, next) => {
  const id = Number(req.params.id); const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
  const active = req.body?.active; const version = req.body?.expectedVersion;
  if (!Number.isSafeInteger(id) || id < 1 || !label || label.length > 48 || /[\u0000-\u001f\u007f]/.test(label) || typeof active !== 'boolean' || !Number.isSafeInteger(version) || version < 1) return res.status(400).json({ error: 'invalid_table_update' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection); const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.table.update'); if (duplicate) return { response: duplicate, event: null };
      const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_tables WHERE id=? FOR UPDATE', [id]); const table = rows[0];
      if (!table) throw Object.assign(new Error('Café table not found.'), { status: 404, code: 'cafe_table_not_found' });
      if (Number(table.version) !== version) throw Object.assign(new Error('Table settings changed on another device.'), { status: 409, code: 'cafe_table_version_conflict' });
      if (!active) {
        const [orders] = await connection.execute<RowDataPacket[]>(`SELECT id FROM cafe_orders WHERE table_id=? AND status IN (${occupiedTableStates.map(() => '?').join(',')}) LIMIT 1 FOR UPDATE`, [id, ...occupiedTableStates]);
        if (orders.length) throw Object.assign(new Error('Settle or move the active table order before deactivating this table.'), { status: 409, code: 'cafe_table_occupied' });
      }
      await connection.execute('UPDATE cafe_tables SET label=?,active=?,version=version+1,updated_by=? WHERE id=?', [label, active, actor.id, id]);
      const response = { table: { id, label, active, version: version + 1 } };
      const event = await writeEvent(connection, actor.id, 'cafe_table', String(id), 'updated', response.table, ['management', 'cafe_cashier']);
      await writeAudit(connection, actor.id, 'cafe.table_updated', 'cafe_table', String(id), { label: table.label, active: Boolean(table.active) }, response.table);
      await saveIdempotent(connection, key, actor.id, 'cafe.table.update', response); return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event); return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'cafe_table_update_failed', message: error.message }); if (error?.code === '23505') return res.status(409).json({ error: 'duplicate_table_label' }); return next(error); }
});

cafeRouter.get('/api/cafe/orders', cafeUser, async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const allowed = ['open', 'sent', 'preparing', 'ready', 'served', 'paid', 'cancelled', 'refunded'];
    if (status && !allowed.includes(status)) return res.status(400).json({ error: 'invalid_order_status' });
    const [orders] = await pool.execute<RowDataPacket[]>(`SELECT * FROM cafe_orders ${status ? 'WHERE status=?' : ''} ORDER BY created_at DESC LIMIT 200`, status ? [status] : []);
    const orderIds = orders.map((x: any) => String(x.id));
    const [items] = orderIds.length ? await pool.execute<RowDataPacket[]>(`SELECT * FROM cafe_order_items WHERE order_id IN (${orderIds.map(() => '?').join(',')}) ORDER BY created_at,id`, orderIds) : [[] as RowDataPacket[]];
    const lineMap = new Map<string, any[]>();
    for (const x of items as any[]) {
      const list = lineMap.get(x.order_id) || [];
      list.push({ id: x.id, menuItemId: x.menu_item_id, name: x.name_snapshot, category: x.category_snapshot, quantity: Number(x.quantity), unitMinor: Number(x.unit_minor), lineMinor: Number(x.line_minor), modifiers: fromJson(x.modifiers_snapshot, []), notes: x.notes });
      lineMap.set(x.order_id, list);
    }
    const map = new Map<string, any>();
    for (const x of orders as any[]) {
      map.set(x.id, {
        id: x.id, tableId: x.table_id == null ? null : Number(x.table_id), stationLabel: x.station_label, status: x.status,
        subtotalMinor: Number(x.subtotal_minor), discountMinor: Number(x.discount_minor),
        serviceChargeRateBps: Number(x.service_charge_rate_bps || 0), serviceChargeMinor: Number(x.service_charge_minor || 0),
        vatRateBps: Number(x.vat_rate_bps || 0), vatMinor: Number(x.vat_minor || 0),
        totalMinor: Number(x.total_minor), paidMinor: Number(x.paid_minor), dueMinor: Number(x.total_minor) - Number(x.paid_minor),
        currency: x.currency, paymentMethod: x.payment_method, shiftId: x.shift_id, version: Number(x.version),
        createdAt: x.created_at, invoiceNumber: x.invoice_number ?? null, settledAt: x.settled_at ?? null,
        receiptSnapshot: fromJson(x.receipt_snapshot_json, null), items: lineMap.get(x.id) || [],
      });
    }
    return res.json({ orders: [...map.values()] });
  } catch (error) { next(error); }
});

cafeRouter.get('/api/cafe/orders/:id', cafeUser, async (req, res, next) => {
  const orderId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!UUID.test(orderId)) return res.status(400).json({ error: 'invalid_order_id' });
  try { const order = await orderView(pool as unknown as PoolConnection, orderId); if (!order) return res.status(404).json({ error: 'order_not_found' }); return res.json({ order }); }
  catch (error) { next(error); }
});

cafeRouter.post('/api/cafe/orders', cafeUser, async (req, res, next) => {
  const parsed = orderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_order', details: parsed.error.issues.map((x: any) => x.message) });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.order.create');
      if (duplicate) return { response: duplicate, event: null };
      const shift = await openCafeShift(connection);
      if (!shift) throw Object.assign(new Error('Open the Café shift before creating an order.'), { status: 409, code: 'cafe_shift_required' });
      let stationLabel = parsed.data.stationLabel || null;
      const tableId = parsed.data.tableId ?? null;
      if (tableId !== null) {
        const [tableRows] = await connection.execute<RowDataPacket[]>('SELECT id,label,active FROM cafe_tables WHERE id=? FOR UPDATE', [tableId]);
        const table = tableRows[0];
        if (!table || !table.active) throw Object.assign(new Error('Selected Café table is unavailable.'), { status: 409, code: 'cafe_table_unavailable' });
        const [activeOrders] = await connection.execute<RowDataPacket[]>(`SELECT id FROM cafe_orders WHERE table_id=? AND status IN (${occupiedTableStates.map(() => '?').join(',')}) LIMIT 1 FOR UPDATE`, [tableId, ...occupiedTableStates]);
        if (activeOrders.length) throw Object.assign(new Error('This table already has an active order; reopen that order instead.'), { status: 409, code: 'cafe_table_occupied', activeOrderId: activeOrders[0].id });
        stationLabel = `Table ${String(table.label)}`;
      }
      const lines = await buildLines(connection, parsed.data.items);
      const subtotal = lines.reduce((sum, line) => sum + line.lineMinor, 0);
      if (!Number.isSafeInteger(subtotal)) throw Object.assign(new Error('Order total exceeds the supported money range.'), { status: 400, code: 'money_range' });
      const currency = lines[0].currency;
      if (lines.some((line) => line.currency !== currency)) throw Object.assign(new Error('An order cannot mix multiple currencies.'), { status: 409, code: 'mixed_currency_menu' });
      if (currency !== shift.currency) throw Object.assign(new Error('The menu currency does not match the open Café shift. Close and reopen the shift after resolving currency settings.'), { status: 409, code: 'shift_currency_mismatch' });
      const rates = await currentCafeRates(connection);
      const charges = orderCharges(subtotal, 0, rates.serviceChargeRateBps, rates.vatRateBps);
      const orderId = randomUUID();
      await connection.execute(
        'INSERT INTO cafe_orders (id,station_label,status,subtotal_minor,discount_minor,service_charge_rate_bps,service_charge_minor,vat_rate_bps,vat_minor,total_minor,paid_minor,currency,shift_id,version,created_by,updated_by,idempotency_key,table_id) VALUES (?, ?, \'open\', ?, 0, ?, ?, ?, ?, ?, 0, ?, ?, 1, ?, ?, ?, ?)',
        [orderId, stationLabel, subtotal, charges.serviceChargeRateBps, charges.serviceChargeMinor, charges.vatRateBps, charges.vatMinor, charges.totalMinor, currency, shift.id, actor.id, actor.id, key, tableId],
      );
      for (const line of lines) await connection.execute('INSERT INTO cafe_order_items (id,order_id,menu_item_id,name_snapshot,category_snapshot,quantity,unit_minor,line_minor,modifiers_snapshot,notes,recipe_snapshot_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [line.id, orderId, line.menuItemId, line.name, line.category, line.quantity, line.unitMinor, line.lineMinor, JSON.stringify(line.modifiers), line.notes, line.recipeSnapshot ? JSON.stringify(line.recipeSnapshot) : null]);
      const order = await orderView(connection, orderId);
      const response = { order };
      const event = await writeEvent(connection, actor.id, 'order', orderId, 'created', { id: orderId, tableId, stationLabel, status: 'open', totalMinor: charges.totalMinor, serviceChargeMinor: charges.serviceChargeMinor, vatMinor: charges.vatMinor, itemCount: lines.length });
      await writeAudit(connection, actor.id, 'order.created', 'order', orderId, null, { subtotalMinor: subtotal, totalMinor: charges.totalMinor, serviceChargeMinor: charges.serviceChargeMinor, vatMinor: charges.vatMinor, lineCount: lines.length });
      await saveIdempotent(connection, key, actor.id, 'cafe.order.create', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.status(result.event ? 201 : 200).json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'order_create_failed', message: error.message });
    return next(error);
  }
});

cafeRouter.post('/api/cafe/orders/:id/items', cafeUser, async (req, res, next) => {
  const orderId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!UUID.test(orderId)) return res.status(400).json({ error: 'invalid_order_id' });
  const parsed = orderItemsUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_order_update' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.order.add_items');
      if (duplicate) return { response: duplicate, event: null };
      const [orders] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_orders WHERE id=? FOR UPDATE', [orderId]);
      const order = orders[0];
      if (!order || !['open', 'sent', 'preparing'].includes(order.status)) throw Object.assign(new Error('Only an active, unserved order can be changed.'), { status: 409, code: 'order_not_editable' });
      if (Number(order.version) !== parsed.data.version) throw Object.assign(new Error('This order changed on another device; refresh it before editing.'), { status: 409, code: 'order_version_conflict' });
      const lines = await buildLines(connection, parsed.data.items);
      if (lines.some((line) => line.currency !== order.currency)) throw Object.assign(new Error('Added items must use the original order currency.'), { status: 409, code: 'mixed_currency_menu' });
      const added = lines.reduce((sum, line) => sum + line.lineMinor, 0);
      const nextSubtotal = Number(order.subtotal_minor) + added;
      if (!Number.isSafeInteger(nextSubtotal)) throw Object.assign(new Error('Order subtotal exceeds the supported money range.'), { status: 400, code: 'money_range' });
      const charges = orderCharges(
        nextSubtotal,
        Number(order.discount_minor),
        Number(order.service_charge_rate_bps || 0),
        Number(order.vat_rate_bps || 0),
      );
      for (const line of lines) await connection.execute('INSERT INTO cafe_order_items (id,order_id,menu_item_id,name_snapshot,category_snapshot,quantity,unit_minor,line_minor,modifiers_snapshot,notes,recipe_snapshot_json) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [line.id, order.id, line.menuItemId, line.name, line.category, line.quantity, line.unitMinor, line.lineMinor, JSON.stringify(line.modifiers), line.notes, line.recipeSnapshot ? JSON.stringify(line.recipeSnapshot) : null]);
      await connection.execute(
        'UPDATE cafe_orders SET subtotal_minor=?,service_charge_minor=?,vat_minor=?,total_minor=?,version=version+1,updated_by=? WHERE id=?',
        [nextSubtotal, charges.serviceChargeMinor, charges.vatMinor, charges.totalMinor, actor.id, order.id],
      );
      const response = { order: await orderView(connection, order.id) };
      const event = await writeEvent(connection, actor.id, 'order', order.id, 'items_added', { id: order.id, totalMinor: charges.totalMinor, addedMinor: added, serviceChargeMinor: charges.serviceChargeMinor, vatMinor: charges.vatMinor, version: Number(order.version) + 1 });
      await writeAudit(connection, actor.id, 'order.items_added', 'order', order.id, { subtotalMinor: Number(order.subtotal_minor), totalMinor: Number(order.total_minor) }, { subtotalMinor: nextSubtotal, totalMinor: charges.totalMinor, serviceChargeMinor: charges.serviceChargeMinor, vatMinor: charges.vatMinor, lineCount: lines.length });
      await saveIdempotent(connection, key, actor.id, 'cafe.order.add_items', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'order_update_failed', message: error.message });
    return next(error);
  }
});

cafeRouter.patch('/api/cafe/orders/:id/status', cafeUser, async (req, res, next) => {
  const orderId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!UUID.test(orderId)) return res.status(400).json({ error: 'invalid_order_id' });
  const { status, version } = req.body || {};
  if (!['sent', 'preparing', 'ready', 'served', 'cancelled'].includes(status) || !Number.isSafeInteger(version) || version < 1) return res.status(400).json({ error: 'invalid_status_transition' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.order.status');
      if (duplicate) return { response: duplicate, event: null };
      const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_orders WHERE id=? FOR UPDATE', [orderId]);
      const order = rows[0];
      if (!order || !transitions[order.status]?.includes(status)) throw Object.assign(new Error(`Order cannot move from ${order?.status || 'missing'} to ${status}.`), { status: 409, code: 'invalid_status_transition' });
      if (Number(order.version) !== version) throw Object.assign(new Error('This order changed on another device; refresh it before updating.'), { status: 409, code: 'order_version_conflict' });
      if (status === 'cancelled' && Number(order.paid_minor) > 0) throw Object.assign(new Error('Refund the paid amount before cancelling the order.'), { status: 409, code: 'refund_required_before_cancel' });
      await connection.execute('UPDATE cafe_orders SET status=?,version=version+1,updated_by=? WHERE id=?', [status, actor.id, order.id]);
      const response = { order: await orderView(connection, order.id) };
      const event = await writeEvent(connection, actor.id, 'order', order.id, 'status_changed', { id: order.id, status, version: Number(order.version) + 1 });
      await writeAudit(connection, actor.id, 'order.status_changed', 'order', order.id, { status: order.status }, { status });
      await saveIdempotent(connection, key, actor.id, 'cafe.order.status', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'order_status_failed', message: error.message });
    return next(error);
  }
});

cafeRouter.post('/api/cafe/orders/:id/payments', cafeUser, async (req, res, next) => {
  const orderId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!UUID.test(orderId)) return res.status(400).json({ error: 'invalid_order_id' });
  const amount = Number(req.body?.amountMinor); const method = req.body?.method;
  if (!Number.isSafeInteger(amount) || amount <= 0 || !['cash', 'instapay', 'card', 'other'].includes(method)) return res.status(400).json({ error: 'invalid_payment' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.order.payment');
      if (duplicate) return { response: duplicate, event: null, inventoryEvents: [] as any[] };
      const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_orders WHERE id=? FOR UPDATE', [orderId]);
      const order = rows[0];
      if (!order || order.status !== 'served') throw Object.assign(new Error('Only a served order can be settled.'), { status: 409, code: 'order_not_payable' });
      const due = Number(order.total_minor) - Number(order.paid_minor);
      if (amount > due) throw Object.assign(new Error('Payment cannot exceed the outstanding amount.'), { status: 400, code: 'overpayment_rejected' });
      const shift = await openCafeShift(connection);
      if (!shift) throw Object.assign(new Error('Open the Café shift before accepting payment.'), { status: 409, code: 'cafe_shift_required' });
      if (shift.currency !== order.currency) throw Object.assign(new Error('The open Café shift uses a different currency from this order.'), { status: 409, code: 'shift_currency_mismatch' });
      const newPaid = Number(order.paid_minor) + amount;
      const status = newPaid === Number(order.total_minor) ? 'paid' : order.status;
      await connection.execute('INSERT INTO payments (id,business_type,business_id,shift_id,kind,amount_minor,currency,method,idempotency_key,created_by) VALUES (?,\'cafe_order\',?,?,\'payment\',?,?,?,?,?)', [randomUUID(), order.id, shift.id, amount, order.currency, method, idempotencyForPayment(key, 'payment'), actor.id]);
      let inventoryEvents: any[] = [];
      if (status === 'paid') {
        inventoryEvents = await consumeOrderRecipes(connection, String(order.id), actor.id);
        const invoiceNumber = order.invoice_number || `PP-${String(order.id).toUpperCase()}`;
        await connection.execute('UPDATE cafe_orders SET paid_minor=?,status=?,payment_method=?,settled_at=CURRENT_TIMESTAMP(3),invoice_number=?,version=version+1,updated_by=? WHERE id=?', [newPaid, status, method, invoiceNumber, actor.id, order.id]);
        const receipt = await buildReceiptSnapshot(connection, String(order.id), invoiceNumber);
        await connection.execute('UPDATE cafe_orders SET receipt_snapshot_json=? WHERE id=?', [JSON.stringify(receipt), order.id]);
      } else {
        await connection.execute('UPDATE cafe_orders SET paid_minor=?,status=?,payment_method=?,version=version+1,updated_by=? WHERE id=?', [newPaid, status, method, actor.id, order.id]);
      }
      const response = { order: await orderView(connection, order.id), paidMinor: amount };
      const event = await writeEvent(connection, actor.id, 'order', order.id, 'payment_received', { id: order.id, paidMinor: newPaid, dueMinor: Number(order.total_minor) - newPaid, status });
      await writeAudit(connection, actor.id, 'order.payment_received', 'order', order.id, { paidMinor: Number(order.paid_minor) }, { paidMinor: newPaid, method, amountMinor: amount });
      await saveIdempotent(connection, key, actor.id, 'cafe.order.payment', response);
      return { response, event, inventoryEvents };
    });
    if (result.event) publishCommittedEvent(result.event);
    result.inventoryEvents.forEach(publishCommittedEvent);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'payment_failed', message: error.message });
    return next(error);
  }
});

cafeRouter.post('/api/cafe/orders/:id/refunds', manager, async (req, res, next) => {
  const orderId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!UUID.test(orderId)) return res.status(400).json({ error: 'invalid_order_id' });
  const amount = Number(req.body?.amountMinor); const method = req.body?.method;
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  if (!Number.isSafeInteger(amount) || amount <= 0 || !['cash', 'instapay', 'card', 'other'].includes(method) || reason.length < 2) return res.status(400).json({ error: 'invalid_refund' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'cafe.order.refund');
      if (duplicate) return { response: duplicate, event: null };
      const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM cafe_orders WHERE id=? FOR UPDATE', [orderId]);
      const order = rows[0];
      if (!order || amount > Number(order.paid_minor)) throw Object.assign(new Error('Refund exceeds the amount paid.'), { status: 409, code: 'invalid_refund_amount' });
      const shift = await openCafeShift(connection);
      if (method === 'cash' && (!shift || shift.currency !== order.currency)) throw Object.assign(new Error('Open a Café shift using the order currency before issuing a cash refund.'), { status: 409, code: 'cafe_shift_required' });
      const shiftId = shift && shift.currency === order.currency ? shift.id : null;
      await connection.execute('INSERT INTO payments (id,business_type,business_id,shift_id,kind,amount_minor,currency,method,idempotency_key,created_by) VALUES (?,\'cafe_order\',?,?,\'refund\',?,?,?,?,?)', [randomUUID(), order.id, shiftId, amount, order.currency, method, idempotencyForPayment(key, 'refund'), actor.id]);
      const paid = Number(order.paid_minor) - amount;
      const status = paid === 0 ? 'refunded' : order.status;
      await connection.execute('UPDATE cafe_orders SET paid_minor=?,status=?,version=version+1,updated_by=? WHERE id=?', [paid, status, actor.id, order.id]);
      const response = { order: await orderView(connection, order.id), refundedMinor: amount };
      const event = await writeEvent(connection, actor.id, 'order', order.id, 'refunded', { id: order.id, refundedMinor: amount, status });
      await writeAudit(connection, actor.id, 'order.refunded', 'order', order.id, { paidMinor: Number(order.paid_minor) }, { paidMinor: paid, reason, method });
      await saveIdempotent(connection, key, actor.id, 'cafe.order.refund', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'refund_failed', message: error.message });
    return next(error);
  }
});
