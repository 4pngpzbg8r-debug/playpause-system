import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { rows, first, fromJson, withTransaction, type TxConnection } from '../db.server';
import { findIdempotent, lockAppState, requiredIdempotencyKey, requireUser, saveIdempotent, writeAudit, writeEvent, readJson, json, HttpError } from '../http.server';
import { publicImageUrl } from './storage.server';
import type { ApiRoute } from './router.server';

export const routes: ApiRoute[] = [];
const UUID = z.string().uuid();
const paymentMethod = z.enum(['cash', 'instapay', 'card', 'other']);
const planSchema = z.object({ name: z.string().trim().min(1).max(191), description: z.string().trim().max(1000).nullable().optional(), priceMinor: z.number().int().safe().min(0), currency: z.string().regex(/^[A-Z]{3}$/), validityDays: z.number().int().min(1).max(3650), discountPercent: z.number().min(0).max(100), coveredChildren: z.number().int().min(1).max(20).default(1), usageLimit: z.number().int().min(1).max(100000).nullable().optional(), active: z.boolean().default(true) }).strict();
const customerSchema = z.object({ name: z.string().trim().min(1).max(191), phone: z.string().trim().max(40).nullable().optional(), email: z.string().trim().email().max(254).nullable().optional(), notes: z.string().trim().max(1000).nullable().optional() }).strict();
const cardSchema = z.object({
  childName: z.string().trim().min(1).max(191),
  childAge: z.number().int().min(0).max(120),
  parentName: z.string().trim().min(1).max(191),
  parentPhone: z.string().trim().min(1).max(40),
  referenceCode: z.string().trim().regex(/^PP-[A-Z0-9-]{6,32}$/),
  photoKey: z.string().regex(/^playpause\/membership\/[0-9a-f-]{36}\.(?:png|jpg|webp)$/i).nullable().optional(),
}).strict();
function paymentKey(key: string, suffix: string) { return createHash('sha256').update(`${key}:${suffix}`).digest('hex'); }
async function membershipEnabled(connection: Pick<TxConnection, 'first'>) {
  const state = await connection.first('SELECT memberships_enabled FROM app_state WHERE id=1');
  return Boolean(state?.memberships_enabled);
}

routes.push({ method: 'GET', pattern: '/api/customers', handler: async ({ request }) => {
  await requireUser(request, ['management', 'kids_cashier']);
  try {
    const term = (new URL(request.url).searchParams.get('q') || '').trim().slice(0, 100);
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    const customers = await rows(
      term ? 'SELECT id,name,phone,email,created_at,updated_at FROM customers WHERE name ILIKE ? OR phone ILIKE ? OR email ILIKE ? ORDER BY updated_at DESC LIMIT 100' : 'SELECT id,name,phone,email,created_at,updated_at FROM customers ORDER BY updated_at DESC LIMIT 100',
      term ? [like, like, like] : [],
    );
    return json({ customers });
  } catch (error) { throw error; }
} });

routes.push({ method: 'POST', pattern: '/api/customers', handler: async ({ request }) => {
  const actor = await requireUser(request, ['management', 'kids_cashier']);
  const body = await readJson(request);
  const parsed = customerSchema.safeParse(body);
  if (!parsed.success) return json({ error: 'invalid_customer', details: parsed.error.issues.map((x) => x.message) }, 400);
  let key: string;
  try { key = requiredIdempotencyKey(request); } catch (error: any) { return json({ error: error.code || 'idempotency_key_required' }, error.status || 400); }
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'customer.create');
      if (duplicate) return { response: duplicate, event: null };
      const id = randomUUID(); const input = parsed.data;
      await connection.execute('INSERT INTO customers (id,name,phone,email,notes,created_by) VALUES (?,?,?,?,?,?)', [id, input.name, input.phone || null, input.email?.toLowerCase() || null, input.notes || null, actor.id]);
      const response = { customer: { id, ...input } };
      await writeEvent(connection, actor.id, 'customer', id, 'created', { id, name: input.name }, ['management', 'kids_cashier', 'cafe_cashier']);
      const event = true;
      await writeAudit(connection, actor.id, 'customer.created', 'customer', id, null, { name: input.name });
      await saveIdempotent(connection, key, actor.id, 'customer.create', response);
      return { response, event };
    });
    
    return json(result.response, result.event ? 201 : 200);
  } catch (error: any) { if (error?.status) return json({ error: error.code || 'customer_create_failed', message: error.message }, error.status); throw error; }
} });

routes.push({ method: 'GET', pattern: '/api/memberships', handler: async ({ request }) => {
  await requireUser(request, ['management', 'kids_cashier']);
  try {
    const enabled = await membershipEnabled({ first });
    const plans = await rows('SELECT id,name,description,price_minor,currency,validity_days,discount_percent,covered_children,usage_limit,active,version FROM membership_plans ORDER BY active DESC,name LIMIT 100');
    const memberships = await rows('SELECT m.id,m.customer_id,c.name AS customer_name,m.plan_id,p.name AS plan_name,m.previous_membership_id,m.starts_at,m.expires_at,m.status,m.uses_count,p.usage_limit,m.plan_snapshot,COALESCE(mv.version,1) AS version FROM memberships m JOIN customers c ON c.id=m.customer_id JOIN membership_plans p ON p.id=m.plan_id LEFT JOIN membership_versions mv ON mv.membership_id=m.id ORDER BY m.created_at DESC LIMIT 200');
    return json({ enabled, plans: plans.map((x: any) => ({ id: x.id, name: x.name, description: x.description, priceMinor: Number(x.price_minor), currency: x.currency, validityDays: Number(x.validity_days), discountPercent: Number(x.discount_percent), coveredChildren: Number(x.covered_children), usageLimit: x.usage_limit === null ? null : Number(x.usage_limit), active: Boolean(x.active), version: Number(x.version) })), memberships: memberships.map((x: any) => { const snapshot = fromJson<any>(x.plan_snapshot, {}); const card = snapshot.card ? { ...snapshot.card, photoUrl: snapshot.card.photoKey ? publicImageUrl(snapshot.card.photoKey) : null } : null; return { id: x.id, customerId: x.customer_id, customerName: x.customer_name, planId: x.plan_id, planName: snapshot.name || x.plan_name, previousMembershipId: x.previous_membership_id, startsAt: x.starts_at, expiresAt: x.expires_at, status: x.status, usesCount: Number(x.uses_count), usageLimit: snapshot.usageLimit === null || snapshot.usageLimit === undefined ? null : Number(snapshot.usageLimit), version: Number(x.version), planSnapshot: snapshot, card }; }) });
  } catch (error) { throw error; }
} });

routes.push({ method: 'POST', pattern: '/api/membership-plans', handler: async ({ request }) => {
  const actor = await requireUser(request, ['management']);
  const body = await readJson(request);
  const parsed = planSchema.safeParse(body);
  if (!parsed.success) return json({ error: 'invalid_plan', details: parsed.error.issues.map((x) => x.message) }, 400);
  let key: string;
  try { key = requiredIdempotencyKey(request); } catch (error: any) { return json({ error: error.code || 'idempotency_key_required' }, error.status || 400); }
  const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'membership_plan.create');
      if (duplicate) return { response: duplicate, event: null };
      if (!await membershipEnabled(connection)) throw new HttpError(409, 'memberships_disabled', 'Enable memberships in Pricing & Offers before adding plans.');
      const id = randomUUID();
      await connection.execute('INSERT INTO membership_plans (id,name,description,price_minor,currency,validity_days,discount_percent,covered_children,usage_limit,active,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [id, input.name, input.description || null, input.priceMinor, input.currency, input.validityDays, input.discountPercent, input.coveredChildren, input.usageLimit ?? null, input.active, actor.id]);
      const response = { plan: { id, ...input, description: input.description || null, usageLimit: input.usageLimit ?? null, version: 1 } };
      await writeEvent(connection, actor.id, 'membership', id, 'plan_created', { id, name: input.name }, ['management', 'kids_cashier']);
      const event = true;
      await writeAudit(connection, actor.id, 'membership.plan_created', 'membership_plan', id, null, { name: input.name, validityDays: input.validityDays, discountPercent: input.discountPercent });
      await saveIdempotent(connection, key, actor.id, 'membership_plan.create', response);
      return { response, event };
    });
     return json(result.response, result.event ? 201 : 200);
  } catch (error: any) { if (error?.status) return json({ error: error.code || 'plan_create_failed', message: error.message }, error.status); throw error; }
} });

routes.push({ method: 'PUT', pattern: '/api/membership-plans/:id', handler: async ({ request, params }) => {
  const actor = await requireUser(request, ['management']);
  const body = await readJson(request);
  const planId = typeof params.id === 'string' ? params.id : '';
  const version = body?.expectedVersion;
  const parsed = planSchema.safeParse(body?.plan);
  if (!UUID.safeParse(planId).success || !Number.isSafeInteger(version) || !parsed.success) return json({ error: 'invalid_plan_update' }, 400);
  let key: string;
  try { key = requiredIdempotencyKey(request); } catch (error: any) { return json({ error: error.code || 'idempotency_key_required' }, error.status || 400); }
  const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'membership_plan.update');
      if (duplicate) return { response: duplicate, event: null };
      if (!await membershipEnabled(connection)) throw new HttpError(409, 'memberships_disabled', 'Membership management is disabled.');
      const rows = await connection.rows('SELECT * FROM membership_plans WHERE id=? FOR UPDATE', [planId]);
      const before = rows[0];
      if (!before) throw new HttpError(404, 'plan_not_found', 'Plan was not found.');
      if (Number(before.version) !== version) throw new HttpError(409, 'plan_version_conflict', 'Plan changed on another device; refresh before editing.');
      await connection.execute('UPDATE membership_plans SET name=?,description=?,price_minor=?,currency=?,validity_days=?,discount_percent=?,covered_children=?,usage_limit=?,active=?,version=version+1 WHERE id=?', [input.name, input.description || null, input.priceMinor, input.currency, input.validityDays, input.discountPercent, input.coveredChildren, input.usageLimit ?? null, input.active, planId]);
      const response = { plan: { id: planId, ...input, version: Number(version) + 1 } };
      await writeEvent(connection, actor.id, 'membership', planId, 'plan_updated', { id: planId, name: input.name }, ['management', 'kids_cashier']);
      const event = true;
      await writeAudit(connection, actor.id, 'membership.plan_updated', 'membership_plan', planId, { version: Number(version), active: Boolean(before.active) }, { version: Number(version) + 1, active: input.active });
      await saveIdempotent(connection, key, actor.id, 'membership_plan.update', response);
      return { response, event };
    });
     return json(result.response);
  } catch (error: any) { if (error?.status) return json({ error: error.code || 'plan_update_failed', message: error.message }, error.status); throw error; }
} });

routes.push({ method: 'POST', pattern: '/api/memberships', handler: async ({ request }) => {
  const actor = await requireUser(request, ['management']);
  const body = await readJson(request);
  const customerId = UUID.safeParse(body?.customerId); const planId = UUID.safeParse(body?.planId);
  const previousId = body?.previousMembershipId == null ? null : UUID.safeParse(body.previousMembershipId);
  const method = paymentMethod.safeParse(body?.paymentMethod || 'cash');
  const card = body?.card == null ? null : cardSchema.safeParse(body.card);
  if (!customerId.success || !planId.success || previousId && !previousId.success || !method.success || (body?.card != null && !card?.success)) return json({ error: 'invalid_membership_purchase' }, 400);
  let key: string;
  try { key = requiredIdempotencyKey(request); } catch (error: any) { return json({ error: error.code || 'idempotency_key_required' }, error.status || 400); }
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'membership.create');
      if (duplicate) return { response: duplicate, event: null };
      if (!await membershipEnabled(connection)) throw new HttpError(409, 'memberships_disabled', 'Memberships are currently disabled.');
      const customers = await connection.rows('SELECT id FROM customers WHERE id=? LIMIT 1', [customerId.data]);
      const plans = await connection.rows('SELECT * FROM membership_plans WHERE id=? AND active=TRUE FOR UPDATE', [planId.data]);
      const plan = plans[0]; if (!customers[0] || !plan) throw new HttpError(404, 'customer_or_plan_not_found', 'Customer or active membership plan was not found.');
      let previous: any = null;
      if (previousId?.success && previousId.data) {
        const oldRows = await connection.rows('SELECT * FROM memberships WHERE id=? AND customer_id=? FOR UPDATE', [previousId.data, customerId.data]);
        previous = oldRows[0]; if (!previous) throw new HttpError(400, 'invalid_renewal_link', 'Renewal must link to the same customer’s previous membership.');
      }
      const start = previous && new Date(previous.expires_at).getTime() > Date.now() ? new Date(previous.expires_at) : new Date();
      const end = new Date(start.getTime() + Number(plan.validity_days) * 86400000);
      const shiftRows = await connection.rows('SELECT id,currency FROM shifts WHERE area=\'kids\' AND status=\'open\' ORDER BY opened_at DESC LIMIT 1 FOR UPDATE');
      const shiftId = shiftRows[0]?.id;
      if (Number(plan.price_minor) > 0 && !shiftId) throw new HttpError(409, 'kids_shift_required', 'Open the Kids Area shift before accepting membership payment.');
      if (Number(plan.price_minor) > 0 && shiftRows[0]?.currency !== plan.currency) throw new HttpError(409, 'shift_currency_mismatch', 'The Kids Area shift uses a different currency. Close it and open a new shift before selling this plan.');
      const id = randomUUID();
      const cardData = card?.success ? card.data : null;
      if (cardData) {
        const duplicateCode = await connection.first('SELECT id FROM memberships WHERE plan_snapshot->\'card\'->>\'referenceCode\'=? LIMIT 1', [cardData.referenceCode]);
        if (duplicateCode) throw new HttpError(409, 'membership_reference_code_exists', 'That membership reference code already exists.');
      }
      const snapshot = { id: plan.id, name: plan.name, description: plan.description, priceMinor: Number(plan.price_minor), currency: plan.currency, validityDays: Number(plan.validity_days), discountPercent: Number(plan.discount_percent), coveredChildren: Number(plan.covered_children), usageLimit: plan.usage_limit === null ? null : Number(plan.usage_limit), card: cardData };
      await connection.execute('INSERT INTO memberships (id,customer_id,plan_id,previous_membership_id,starts_at,expires_at,status,uses_count,plan_snapshot,created_by) VALUES (?,?,?,?,?,?,\'active\',0,?,?)', [id, customerId.data, planId.data, previous?.id || null, start, end, JSON.stringify(snapshot), actor.id]);
      await connection.execute('INSERT INTO membership_versions (membership_id,version) VALUES (?,1)', [id]);
      if (Number(plan.price_minor) > 0) await connection.execute('INSERT INTO payments (id,business_type,business_id,shift_id,kind,amount_minor,currency,method,idempotency_key,created_by) VALUES (?,\'membership\',?,?,\'payment\',?,?,?,?,?)', [randomUUID(), id, shiftId, plan.price_minor, plan.currency, method.data, paymentKey(key, 'purchase'), actor.id]);
      const response = { membership: { id, customerId: customerId.data, planId: planId.data, previousMembershipId: previous?.id || null, startsAt: start, expiresAt: end, status: 'active', planSnapshot: snapshot, card: cardData ? { ...cardData, photoUrl: cardData.photoKey ? publicImageUrl(cardData.photoKey) : null } : null } };
      await writeEvent(connection, actor.id, 'membership', id, previous ? 'renewed' : 'created', { id, customerId: customerId.data, planId: planId.data, expiresAt: end }, ['management', 'kids_cashier']);
      const event = true;
      await writeAudit(connection, actor.id, previous ? 'membership.renewed' : 'membership.created', 'membership', id, null, { customerId: customerId.data, planId: planId.data, priceMinor: Number(plan.price_minor) });
      await saveIdempotent(connection, key, actor.id, 'membership.create', response);
      return { response, event };
    });
     return json(result.response, result.event ? 201 : 200);
  } catch (error: any) { if (error?.status) return json({ error: error.code || 'membership_create_failed', message: error.message }, error.status); throw error; }
} });

routes.push({ method: 'PATCH', pattern: '/api/memberships/:id/status', handler: async ({ request, params }) => {
  const actor = await requireUser(request, ['management']);
  const body = await readJson(request);
  const membershipId = typeof params.id === 'string' ? params.id : '';
  const status = body?.status;
  const expectedVersion = body?.expectedVersion;
  if (!UUID.safeParse(membershipId).success || !['active', 'suspended', 'cancelled'].includes(status) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) return json({ error: 'invalid_membership_status' }, 400);
  let key: string;
  try { key = requiredIdempotencyKey(request); } catch (error: any) { return json({ error: error.code || 'idempotency_key_required' }, error.status || 400); }
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'membership.status');
      if (duplicate) return { response: duplicate, event: null };
      const rows = await connection.rows('SELECT m.*,COALESCE(mv.version,1) AS version FROM memberships m LEFT JOIN membership_versions mv ON mv.membership_id=m.id WHERE m.id=? FOR UPDATE OF m', [membershipId]);
      if (!rows[0]) throw new HttpError(404, 'membership_not_found', 'Membership not found.');
      const before = rows[0];
      if (Number(before.version) !== expectedVersion) throw new HttpError(409, 'membership_version_conflict', 'Membership changed on another device; refresh before editing.');
      if (before.status === status) {
        const response = { id: membershipId, status, version: Number(before.version) };
        await saveIdempotent(connection, key, actor.id, 'membership.status', response);
        return { response, event: null };
      }
      await connection.execute('UPDATE memberships SET status=? WHERE id=?', [status, membershipId]);
      await connection.execute('INSERT INTO membership_versions (membership_id,version) VALUES (?,?) ON CONFLICT (membership_id) DO UPDATE SET version=membership_versions.version+1', [membershipId, Number(before.version) + 1]);
      const response = { id: membershipId, status, version: Number(before.version) + 1 };
      await writeEvent(connection, actor.id, 'membership', membershipId, 'status_changed', { id: membershipId, status }, ['management', 'kids_cashier']);
      const event = true;
      await writeAudit(connection, actor.id, 'membership.status_changed', 'membership', membershipId, { status: before.status, version: Number(before.version) }, { status, version: response.version });
      await saveIdempotent(connection, key, actor.id, 'membership.status', response);
      return { response, event };
    });
     return json(result.response);
  } catch (error: any) { if (error?.status) return json({ error: error.code || 'membership_status_failed', message: error.message }, error.status); throw error; }
} });
