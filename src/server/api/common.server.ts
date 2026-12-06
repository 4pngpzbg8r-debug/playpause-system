import { rows, fromJson } from '@/server/db.server';
import { json, requireUser, type Role } from '@/server/http.server';
import { publicImageUrl } from '@/server/api/storage.server';
import type { ApiRoute } from '@/server/api/router.server';

function jsonValue(value: unknown, fallback: any = []) { return fromJson(value, fallback); }
function businessDayWindow(timezone: string, at = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (k: string) => parts.find((x) => x.type === k)?.value || '';
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  const [y, m, d] = date.split('-').map(Number);
  const toUtc = (year: number, month: number, day: number) => {
    const target = Date.UTC(year, month - 1, day, 0, 0, 0);
    let guess = target;
    for (let i = 0; i < 4; i++) {
      const p = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess));
      const g = (k: string) => Number(p.find((x) => x.type === k)?.value || 0);
      const represented = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
      guess += target - represented;
    }
    return new Date(guess);
  };
  const start = toUtc(y, m, d);
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  const end = toUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  return { date, start, end };
}

async function bootstrap(request: Request): Promise<Response> {
  const actor = await requireUser(request);
    const user = actor; const role = user.role as Role;
    const [state] = await rows('SELECT memberships_enabled, pricing_version FROM app_state WHERE id = 1');
    const [pr] = await rows('SELECT currency, timezone, interval_minutes, interval_rates, promotions, membership_enabled, membership_discount_percent, sibling_discount_percent, companion_free_count, companion_fee_minor, overtime_grace_minutes, overtime_half_hour_minor, version FROM pricing_config WHERE id = 1');
    const shifts = await rows(
      role === 'management' ? 'SELECT * FROM shifts ORDER BY opened_at DESC LIMIT 30' : 'SELECT * FROM shifts WHERE area = ? ORDER BY opened_at DESC LIMIT 20',
      role === 'management' ? [] : [role === 'kids_cashier' ? 'kids' : 'cafe'],
    );
    const result: Record<string, any> = {
      user: { id: user.id, email: user.email, name: user.display_name, role },
      membershipEnabled: Boolean(state?.memberships_enabled),
      pricing: pr ? { currency: pr.currency, timezone: pr.timezone, intervalMinutes: Number(pr.interval_minutes), intervalRates: jsonValue(pr.interval_rates), promotions: jsonValue(pr.promotions), membershipEnabled: Boolean(pr.membership_enabled), membershipDiscountPercent: Number(pr.membership_discount_percent), siblingDiscountPercent: Number(pr.sibling_discount_percent ?? 10), companionFreeCount: Number(pr.companion_free_count ?? 1), companionFeeMinor: Number(pr.companion_fee_minor ?? 5000), overtimeGraceMinutes: Number(pr.overtime_grace_minutes ?? 15), overtimeHalfHourMinor: pr.overtime_half_hour_minor == null ? null : Number(pr.overtime_half_hour_minor), version: Number(pr.version) } : null,
      shifts,
    };
    if (role === 'management' || role === 'kids_cashier') {
      const tickets = await rows('SELECT id, code, business_date, daily_number, invoice_number, receipt_snapshot_json, child_name, child_age, parent_name, parent_phone, customer_id, siblings, sibling_names_json, supervisors, companion_count, duration_minutes, started_at, expected_end_at, checked_out_at, expiration_notified_at, overtime_billed_intervals, status, base_minor, discount_minor, total_minor, paid_minor, currency, membership_id, shift_id FROM kids_tickets WHERE status = \'active\' ORDER BY started_at DESC LIMIT 250');
      result.tickets = tickets.map((x: any) => ({ id: x.id, code: Number(x.code), businessDate: x.business_date, dailyNumber: x.daily_number == null ? null : Number(x.daily_number), ticketNumber: x.daily_number == null ? Number(x.code) : Number(x.daily_number), invoiceNumber: x.invoice_number || null, receiptSnapshot: jsonValue(x.receipt_snapshot_json, null), childName: x.child_name, childAge: x.child_age == null ? null : Number(x.child_age), parentName: x.parent_name, parentPhone: x.parent_phone, customerId: x.customer_id, siblings: Number(x.siblings), siblingNames: jsonValue(x.sibling_names_json, []), supervisors: Number(x.supervisors), companionCount: x.companion_count == null ? Number(x.supervisors) : Number(x.companion_count), durationMinutes: Number(x.duration_minutes), startedAt: x.started_at, expectedEndAt: x.expected_end_at, expirationNotifiedAt: x.expiration_notified_at, overtimeBilledIntervals: Number(x.overtime_billed_intervals || 0), status: x.status, baseMinor: Number(x.base_minor), discountMinor: Number(x.discount_minor), totalMinor: Number(x.total_minor), paidMinor: Number(x.paid_minor), currency: x.currency, membershipId: x.membership_id, shiftId: x.shift_id }));
      const customers = await rows('SELECT id, name, phone, email FROM customers ORDER BY updated_at DESC LIMIT 200');
      result.customers = customers;
      if (Boolean(state?.memberships_enabled)) {
        const plans = await rows('SELECT id, name, description, price_minor, currency, validity_days, discount_percent, usage_limit, active FROM membership_plans ORDER BY active DESC, name LIMIT 100');
        const memberships = await rows('SELECT m.id, m.customer_id, c.name AS customer_name, m.plan_id, p.name AS plan_name, m.starts_at, m.expires_at, m.status, m.uses_count, p.usage_limit, m.plan_snapshot FROM memberships m JOIN customers c ON c.id=m.customer_id JOIN membership_plans p ON p.id=m.plan_id ORDER BY m.created_at DESC LIMIT 200');
        result.membershipPlans = plans.map((x: any) => ({ ...x, priceMinor: Number(x.price_minor), validityDays: Number(x.validity_days), discountPercent: Number(x.discount_percent), usageLimit: x.usage_limit === null ? null : Number(x.usage_limit) }));
        result.memberships = memberships.map((x: any) => ({ id: x.id, customerId: x.customer_id, customerName: x.customer_name, planId: x.plan_id, planName: x.plan_name, startsAt: x.starts_at, expiresAt: x.expires_at, status: x.status, usesCount: Number(x.uses_count), usageLimit: x.usage_limit === null ? null : Number(x.usage_limit), planSnapshot: jsonValue(x.plan_snapshot, {}) }));
      }
    }
    if (role === 'management' || role === 'cafe_cashier') {
      const categories = await rows('SELECT id, name, name_ar, sort_order FROM menu_categories WHERE active=TRUE ORDER BY sort_order, name');
      const items = await rows('SELECT id, category_id, name, name_ar, description, price_minor, currency, variants_json, addons_json, image_key, active FROM menu_items WHERE active=TRUE ORDER BY name');
      result.menu = { categories, items: items.map((x: any) => ({ id: x.id, categoryId: x.category_id, name: x.name, nameAr: x.name_ar, description: x.description, priceMinor: Number(x.price_minor), currency: x.currency, variants: jsonValue(x.variants_json), addons: jsonValue(x.addons_json), imageKey: x.image_key || null, imageUrl: x.image_key ? publicImageUrl(x.image_key) : null, active: Boolean(x.active) })) };
      const orders = await rows('SELECT o.*, (SELECT COUNT(*) FROM cafe_order_items i WHERE i.order_id=o.id) AS item_count FROM cafe_orders o WHERE o.status NOT IN (\'paid\',\'cancelled\',\'refunded\') ORDER BY o.created_at DESC LIMIT 200');
      result.orders = orders.map((x: any) => ({ id: x.id, stationLabel: x.station_label, status: x.status, subtotalMinor: Number(x.subtotal_minor), discountMinor: Number(x.discount_minor), totalMinor: Number(x.total_minor), paidMinor: Number(x.paid_minor), currency: x.currency, paymentMethod: x.payment_method, shiftId: x.shift_id, version: Number(x.version), itemCount: Number(x.item_count), createdAt: x.created_at }));
    }
    if (role === 'management') {
      const users = await rows('SELECT id, email, display_name, role, active, created_at, updated_at FROM app_users ORDER BY active DESC, role, display_name');
      const inventory = await rows('SELECT id, name, unit, quantity, reorder_level, active, updated_at FROM inventory_items ORDER BY active DESC, name LIMIT 300');
      const messages = await rows('SELECT m.id, m.channel, m.body, m.audience_json, m.sender_id, u.display_name AS sender_name, m.created_at FROM team_messages m JOIN app_users u ON u.id=m.sender_id ORDER BY m.created_at DESC LIMIT 100');
      result.users = users; result.inventory = inventory; result.messages = messages.map((x: any) => ({ ...x, audience: jsonValue(x.audience_json) }));
    } else {
      const channel = role === 'kids_cashier' ? 'kids' : 'cafe';
      const messages = await rows('SELECT m.id, m.channel, m.body, m.audience_json, m.sender_id, u.display_name AS sender_name, m.created_at FROM team_messages m JOIN app_users u ON u.id=m.sender_id WHERE m.channel IN (\'team\', ?) ORDER BY m.created_at DESC LIMIT 100', [channel]);
      result.messages = messages.filter((x: any) => jsonValue(x.audience_json, []).includes(role)).map((x: any) => ({ ...x, audience: jsonValue(x.audience_json) }));
    }
    return json(result);

}

async function audit(request: Request): Promise<Response> {
  await requireUser(request, ['management']);
    const values = new URL(request.url).searchParams.getAll('limit');
    const limit = values.length === 1 ? Number(values[0]) : 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return json({ error: 'invalid_audit_limit' }, 400);
    const entries = await rows(
      'SELECT a.id,a.actor_id,a.action,a.entity,a.entity_id,a.before_json,a.after_json,a.created_at,u.display_name AS actor_name,u.email AS actor_email FROM audit_log a LEFT JOIN app_users u ON u.id=a.actor_id ORDER BY a.created_at DESC,a.id DESC LIMIT ?',
      [limit],
    );
    return json({ entries: entries.map((row: any) => ({ id: row.id, actorId: row.actor_id, actorName: row.actor_name, actorEmail: row.actor_email, action: row.action, entity: row.entity, entityId: row.entity_id, before: jsonValue(row.before_json, null), after: jsonValue(row.after_json, null), createdAt: row.created_at })) });

}

async function dailyReport(request: Request): Promise<Response> {
  await requireUser(request, ['management']);
    const [row] = await rows('SELECT timezone, currency FROM pricing_config WHERE id=1');
    const timezone = String(row?.timezone || 'Africa/Cairo');
    const { date, start, end } = businessDayWindow(timezone);
    const payments = await rows(
      `SELECT business_type, kind, method, currency, SUM(amount_minor) AS total_minor, COUNT(*) AS count FROM payments WHERE created_at >= ? AND created_at < ? GROUP BY business_type, kind, method, currency ORDER BY business_type, kind, method`, [start, end],
    );
    const tickets = await rows('SELECT status, COUNT(*) AS count FROM kids_tickets WHERE started_at >= ? AND started_at < ? GROUP BY status', [start, end]);
    const orders = await rows('SELECT status, COUNT(*) AS count FROM cafe_orders WHERE created_at >= ? AND created_at < ? GROUP BY status', [start, end]);
    return json({ date, timezone, currency: row?.currency || 'EGP', payments: payments.map((x: any) => ({ ...x, totalMinor: Number(x.total_minor), count: Number(x.count) })), tickets: tickets.map((x) => ({ ...x, count: Number(x.count) })), orders: orders.map((x) => ({ ...x, count: Number(x.count) })) });

}

export const routes: ApiRoute[] = [
  { method: 'GET', pattern: '/api/bootstrap', handler: ({ request }) => bootstrap(request) },
  { method: 'GET', pattern: '/api/audit', handler: ({ request }) => audit(request) },
  { method: 'GET', pattern: '/api/reports/daily', handler: ({ request }) => dailyReport(request) },
];
