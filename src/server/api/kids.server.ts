import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import { rows, fromJson, withTransaction as hostedTransaction, type TxConnection } from '../db.server';
import { HttpError, json, readJson, requireUser as authenticate, requiredIdempotencyKey as hostedKey, findIdempotent as hostedFind, lockAppState as hostedLock, saveIdempotent as hostedSave, writeAudit as hostedAudit, writeEvent as hostedEvent, type AppUser, type Role } from '../http.server';
import type { ApiRoute } from './router.server';

// Local migration adapters preserve the original validation and response paths.
// No Express, MySQL, Socket.IO, or external domain module is used at runtime.
type RowDataPacket = Record<string, any>;
type PoolConnection = Omit<TxConnection, 'execute'> & {
  execute: <T = unknown>(query: string, values?: unknown[]) => Promise<any>;
};
function adapt(tx: TxConnection): PoolConnection {
  return {
    ...tx,
    execute: async <T = unknown>(query: string, values: unknown[] = []): Promise<any> => {
      if (/^\s*SELECT\b/i.test(query)) return [await tx.rows(query, values)];
      await tx.execute(query, values);
      return [[], undefined];
    },
  } as PoolConnection;
}
function withTransaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  return hostedTransaction(tx => work(adapt(tx)));
}
const pool = {
  execute: async <T = unknown>(query: string, values: unknown[] = []): Promise<[RowDataPacket[]]> => [await rows(query, values)],
  query: async <T = unknown>(query: string, values: unknown[] = []): Promise<[RowDataPacket[]]> => [await rows(query, values)],
};
const lockAppState = hostedLock;
const findIdempotent = hostedFind;
const saveIdempotent = hostedSave;
const writeAudit = hostedAudit;
async function writeEvent(...args: Parameters<typeof hostedEvent>): Promise<{ seq: null }> {
  await hostedEvent(...args);
  return { seq: null };
}
// Database publications handle delivery after commit.
function publishCommittedEvent(_event: unknown): void {}
interface LegacyRequest {
  request: Request;
  body: unknown;
  query: Record<string, string>;
  params: Record<string, string>;
  actor: AppUser;
}
function userOf(req: LegacyRequest): AppUser { return req.actor; }
function requiredIdempotencyKey(req: LegacyRequest): string { return hostedKey(req.request); }
type LegacyResponse = { status(code: number): LegacyResponse; json(body: unknown): Response };
type LegacyHandler = (req: LegacyRequest, res: LegacyResponse, next: (error: unknown) => never) => Promise<Response | undefined>;
const kidsUser: Role[] = ['management', 'kids_cashier'];
function requireUser(roles: Role[]): Role[] { return roles; }
export const routes: ApiRoute[] = [];
function register(method: string, pattern: string, roles: Role[], handler: LegacyHandler): void {
  routes.push({ method, pattern, handler: async ({ request, params }) => {
    const actor = await authenticate(request, roles);
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const body = method === 'GET' || pattern === '/api/kids/overtime/sweep' ? undefined : await readJson(request);
    let status = 200;
    const res: LegacyResponse = {
      status(code) { status = code; return this; },
      json(value) { return json(value, status); },
    };
    const response = await handler({ request, params, query, body, actor }, res, error => { throw error; });
    if (!response) throw new HttpError(500, 'missing_response');
    return response;
  } });
}
const kidsRouter = {
  get: (pattern: string, roles: Role[], handler: LegacyHandler) => register('GET', pattern, roles, handler),
  post: (pattern: string, roles: Role[], handler: LegacyHandler) => register('POST', pattern, roles, handler),
  patch: (pattern: string, roles: Role[], handler: LegacyHandler) => register('PATCH', pattern, roles, handler),
};

type IntervalRate = { interval: number; priceMinor: number; enabled?: boolean };
type Promotion = {
  id: string; name: string; description?: string; enabled: boolean; priority: number;
  kind: 'percent' | 'fixed' | 'fixed_price' | 'free_additional_intervals';
  value: number; weekdays: number[]; startDate?: string; endDate?: string;
  startTime?: string; endTime?: string; minMinutes?: number; maxMinutes?: number;
  members: 'any' | 'members' | 'non_members'; stacking: 'exclusive' | 'stack';
};
type PricingConfig = {
  currency: string; timezone: string; intervalMinutes: number;
  intervalRates: IntervalRate[]; promotions: Promotion[];
  membershipEnabled: boolean; membershipDiscountPercent: number; version: number;
  siblingDiscountPercent?: number; companionFreeCount?: number; companionFeeMinor?: number;
  overtimeGraceMinutes?: number; overtimeHalfHourMinor?: number | null;
  kidsVatEnabled?: boolean; kidsVatPercent?: number;
};
type PricingSnapshot = {
  currency: string; timezone: string; configVersion: number; durationMinutes: number;
  baseMinor: number; discountMinor: number; taxableMinor: number; vatEnabled: boolean; vatPercent: number; vatMinor: number; totalMinor: number; applied: Array<{ id: string; name: string; kind: string; discountMinor: number }>;
};

class PricingError extends Error { constructor(message: string) { super(message); this.name = 'PricingError'; } }

function isoDateIsValid(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
function timeSegments(start?: string, end?: string): Array<[number, number]> {
  if (!start || !end) return [[0, 1440]];
  const minute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const a = minute(start), b = minute(end);
  return a <= b ? [[a, b]] : [[a, 1439], [0, b]];
}
function isOvernight(p: Promotion) { return Boolean(p.startTime && p.endTime && p.startTime > p.endTime); }
function nextIsoDate(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}
function previousIsoDate(value: string) {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}
function promotionRangesOverlap(a: Promotion, b: Promotion) {
  const activeDays = (p: Promotion) => {
    const startDays = p.weekdays.length ? p.weekdays : [0, 1, 2, 3, 4, 5, 6];
    return isOvernight(p) ? [...new Set([...startDays, ...startDays.map((d) => (d + 1) % 7)])] : startDays;
  };
  const aDays = activeDays(a);
  const bDays = activeDays(b);
  if (!aDays.some((d) => bDays.includes(d))) return false;
  const aStart = a.startDate ? Date.parse(`${a.startDate}T00:00:00Z`) : -Infinity;
  const aEnd = a.endDate ? Date.parse(`${a.endDate}T23:59:59.999Z`) + (isOvernight(a) ? 86400000 : 0) : Infinity;
  const bStart = b.startDate ? Date.parse(`${b.startDate}T00:00:00Z`) : -Infinity;
  const bEnd = b.endDate ? Date.parse(`${b.endDate}T23:59:59.999Z`) + (isOvernight(b) ? 86400000 : 0) : Infinity;
  if (aStart > bEnd || bStart > aEnd) return false;
  const aMin = a.minMinutes ?? 1, aMax = a.maxMinutes ?? Infinity;
  const bMin = b.minMinutes ?? 1, bMax = b.maxMinutes ?? Infinity;
  if (aMin > bMax || bMin > aMax) return false;
  if (a.members !== 'any' && b.members !== 'any' && a.members !== b.members) return false;
  return timeSegments(a.startTime, a.endTime).some(([x1, x2]) => timeSegments(b.startTime, b.endTime).some(([y1, y2]) => x1 <= y2 && y1 <= x2));
}

function validatePricingConfig(config: PricingConfig): string[] {
  const errors: string[] = [];
  if (!/^[A-Z]{3}$/.test(config.currency)) errors.push('Currency must be a three-letter ISO code.');
  try { new Intl.DateTimeFormat('en', { timeZone: config.timezone }); } catch { errors.push('Choose a valid business timezone.'); }
  if (!Number.isInteger(config.intervalMinutes) || config.intervalMinutes < 1 || config.intervalMinutes > 1440) errors.push('Billing interval must be between 1 and 1440 minutes.');
  if (!Number.isFinite(config.membershipDiscountPercent) || config.membershipDiscountPercent < 0 || config.membershipDiscountPercent > 100) errors.push('Membership discount must be between 0 and 100%.');
  if (config.siblingDiscountPercent !== undefined && (!Number.isFinite(config.siblingDiscountPercent) || config.siblingDiscountPercent < 0 || config.siblingDiscountPercent > 100)) errors.push('Sibling discount must be between 0 and 100%.');
  if (config.companionFreeCount !== undefined && (!Number.isInteger(config.companionFreeCount) || config.companionFreeCount < 0 || config.companionFreeCount > 20)) errors.push('Free companion count must be an integer from 0 to 20.');
  if (config.companionFeeMinor !== undefined && (!Number.isSafeInteger(config.companionFeeMinor) || config.companionFeeMinor < 0)) errors.push('Companion charge must be a non-negative safe minor-unit amount.');
  if (config.overtimeGraceMinutes !== undefined && (!Number.isInteger(config.overtimeGraceMinutes) || config.overtimeGraceMinutes < 0 || config.overtimeGraceMinutes > 120)) errors.push('Overtime grace period must be between 0 and 120 minutes.');
  if (config.overtimeHalfHourMinor !== undefined && config.overtimeHalfHourMinor !== null && (!Number.isSafeInteger(config.overtimeHalfHourMinor) || config.overtimeHalfHourMinor < 0)) errors.push('Overtime rate must be a non-negative safe minor-unit amount.');
  const rates = new Set<number>();
  for (const rate of config.intervalRates || []) {
    if (!Number.isInteger(rate.interval) || rate.interval < 1) errors.push('Rate intervals must be positive whole numbers.');
    if (rates.has(rate.interval)) errors.push(`Duplicate interval rate ${rate.interval}.`);
    rates.add(rate.interval);
    if (!Number.isSafeInteger(rate.priceMinor) || rate.priceMinor < 0) errors.push('Interval prices must be non-negative whole minor units.');
  }
  for (const promo of config.promotions || []) {
    if (!promo.id || !promo.name.trim()) errors.push('Each promotion needs an id and name.');
    if (!Number.isSafeInteger(promo.priority) || promo.priority < 0 || promo.priority > 10000) errors.push(`Promotion ${promo.name} must have a priority from 0 to 10000.`);
    if (!Number.isFinite(promo.value) || promo.value < 0) errors.push(`Promotion ${promo.name} has an invalid value.`);
    if (promo.kind === 'percent' && promo.value > 100) errors.push(`Promotion ${promo.name} cannot exceed 100%.`);
    if (promo.kind === 'fixed' || promo.kind === 'fixed_price' || promo.kind === 'free_additional_intervals') {
      if (!Number.isSafeInteger(promo.value)) errors.push(`Promotion ${promo.name} must use a whole minor-unit/interval value.`);
    }
    if (promo.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) errors.push(`Promotion ${promo.name} contains an invalid weekday.`);
    if (promo.startDate && !isoDateIsValid(promo.startDate) || promo.endDate && !isoDateIsValid(promo.endDate)) errors.push(`Promotion ${promo.name} has an invalid effective date.`);
    if (promo.startDate && promo.endDate && promo.startDate > promo.endDate) errors.push(`Promotion ${promo.name} starts after it ends.`);
    for (const time of [promo.startTime, promo.endTime]) if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) errors.push(`Promotion ${promo.name} has an invalid local time.`);
    if (promo.startTime && !promo.endTime || !promo.startTime && promo.endTime) errors.push(`Promotion ${promo.name} must have both start and end times.`);
    if (promo.startTime && promo.startTime === promo.endTime) errors.push(`Promotion ${promo.name} must have a non-zero time window.`);
    if (promo.minMinutes !== undefined && (!Number.isInteger(promo.minMinutes) || promo.minMinutes < 1 || promo.minMinutes > 1440)) errors.push(`Promotion ${promo.name} has an invalid minimum duration.`);
    if (promo.maxMinutes !== undefined && (!Number.isInteger(promo.maxMinutes) || promo.maxMinutes < 1 || promo.maxMinutes > 1440)) errors.push(`Promotion ${promo.name} has an invalid maximum duration.`);
    if (promo.minMinutes !== undefined && promo.maxMinutes !== undefined && promo.minMinutes > promo.maxMinutes) errors.push(`Promotion ${promo.name} has an invalid duration range.`);
  }
  const enabledExclusive = (config.promotions || []).filter((p) => p.enabled && p.stacking === 'exclusive');
  for (let i = 0; i < enabledExclusive.length; i++) for (let j = i + 1; j < enabledExclusive.length; j++) {
    const a = enabledExclusive[i], b = enabledExclusive[j];
    if (promotionRangesOverlap(a, b) && a.priority === b.priority) errors.push(`Exclusive promotions “${a.name}” and “${b.name}” overlap at the same priority; set an explicit order.`);
  }
  return [...new Set(errors)];
}

function dateParts(at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value || '';
  const weekdayIndex = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  return { date: `${get('year')}-${get('month')}-${get('day')}`, weekdayIndex, time: `${get('hour')}:${get('minute')}` };
}
function timeMatches(now: string, start?: string, end?: string) {
  if (!start || !end) return true;
  return start <= end ? now >= start && now <= end : now >= start || now <= end;
}
function eligible(p: Promotion, duration: number, at: Date, timezone: string, member: boolean) {
  const d = dateParts(at, timezone);
  const earlyOvernightSegment = isOvernight(p) && Boolean(p.endTime) && d.time <= p.endTime!;
  const ruleDate = earlyOvernightSegment ? previousIsoDate(d.date) : d.date;
  const ruleWeekday = earlyOvernightSegment ? (d.weekdayIndex + 6) % 7 : d.weekdayIndex;
  if (p.weekdays.length && !p.weekdays.includes(ruleWeekday)) return false;
  if (p.startDate && ruleDate < p.startDate || p.endDate && ruleDate > p.endDate) return false;
  if (!timeMatches(d.time, p.startTime, p.endTime)) return false;
  if (p.minMinutes !== undefined && duration < p.minMinutes || p.maxMinutes !== undefined && duration > p.maxMinutes) return false;
  if (p.members === 'members' && !member || p.members === 'non_members' && member) return false;
  return true;
}

function calculateKidsPrice(input: { config: PricingConfig; durationMinutes: number; at?: Date; isMember?: boolean }): PricingSnapshot {
  const { config } = input;
  const errors = validatePricingConfig(config);
  if (errors.length) throw new PricingError(errors.join(' '));
  const duration = input.durationMinutes;
  if (!Number.isInteger(duration) || duration <= 0 || duration > 24 * 60) throw new PricingError('Duration must be between 1 and 1440 minutes.');
  if (!config.intervalRates.length) throw new PricingError('Kids Area pricing is not configured yet. Ask a manager to publish interval rates.');
  const intervalCount = Math.ceil(duration / config.intervalMinutes);
  const rates = [...config.intervalRates].filter((x) => x.enabled !== false).sort((a, b) => a.interval - b.interval);
  if (!rates.length || !rates.some((r) => r.interval === 1)) throw new PricingError('Configure an enabled rate for the first billing interval.');
  let base = 0;
  const used: number[] = [];
  const hasHalfHourSteps = duration % 30 === 0;
  for (let i = 1; i <= intervalCount; i++) {
    const rate = rates.find((r) => r.interval === i) || rates.filter((r) => r.interval <= i).at(-1);
    if (!rate) throw new PricingError(`No price rule covers interval ${i}.`);
    const elapsedInLastInterval = duration - (i - 1) * config.intervalMinutes;
    const portionMinutes = Math.min(config.intervalMinutes, elapsedInLastInterval);
    const isHalfStepPartial = i === intervalCount && portionMinutes < config.intervalMinutes && hasHalfHourSteps;
    const priceMinor = isHalfStepPartial ? Math.round(rate.priceMinor * portionMinutes / config.intervalMinutes) : rate.priceMinor;
    base += priceMinor;
    used.push(priceMinor);
  }
  if (!Number.isSafeInteger(base)) throw new PricingError('Calculated price is outside supported money range.');
  const at = input.at || new Date();
  const member = Boolean(input.isMember && config.membershipEnabled);
  const active = config.promotions.filter((p) => p.enabled && eligible(p, duration, at, config.timezone, member)).sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
  const selectedExclusive = active.find((p) => p.stacking === 'exclusive');
  const stackable = active.filter((p) => p.stacking === 'stack');
  const applied: PricingSnapshot['applied'] = [];
  let total = base;
  const apply = (p: Promotion) => {
    const before = total;
    if (p.kind === 'percent') total = Math.round(total * (1 - p.value / 100));
    else if (p.kind === 'fixed') total = Math.max(0, total - p.value);
    else if (p.kind === 'fixed_price') total = Math.min(total, p.value);
    else if (p.kind === 'free_additional_intervals') {
      const free = Math.min(intervalCount - 1, p.value);
      for (let i = 0; i < free; i++) total = Math.max(0, total - used[intervalCount - 1 - i]);
    }
    applied.push({ id: p.id, name: p.name, kind: p.kind, discountMinor: Math.max(0, before - total) });
  };
  if (selectedExclusive) apply(selectedExclusive);
  for (const p of stackable) apply(p);
  if (!applied.length && member && config.membershipDiscountPercent > 0) {
    const before = total;
    total = Math.round(total * (1 - config.membershipDiscountPercent / 100));
    applied.push({ id: 'membership', name: 'Membership benefit', kind: 'membership_percent', discountMinor: before - total });
  }
  const taxableMinor = Math.max(0, Math.round(total));
  const vatEnabled = Boolean(config.kidsVatEnabled);
  const vatPercent = Number(config.kidsVatPercent ?? 14);
  const vatMinor = vatEnabled ? Math.round(taxableMinor * vatPercent / 100) : 0;
  return { currency: config.currency, timezone: config.timezone, configVersion: config.version, durationMinutes: duration, baseMinor: base, discountMinor: base - taxableMinor, taxableMinor, vatEnabled, vatPercent, vatMinor, totalMinor: taxableMinor, applied };
}

function cairoBusinessDate(at: Date): string {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new Error('A valid timestamp is required for Cairo ticket numbering.');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const value = (name: string) => parts.find((part) => part.type === name)?.value || '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

const method = z.enum(['cash', 'instapay', 'card', 'other']);
const id = z.string().uuid();
const ticketInput = z.object({
  childName: z.string().trim().min(1).max(191), childAge: z.number().int().min(0).max(120).optional().nullable(), parentName: z.string().trim().max(191).optional().nullable(),
  parentPhone: z.string().trim().max(40).optional().nullable(), customerId: id.optional().nullable(),
  siblings: z.number().int().min(0).max(20).default(0), siblingNames: z.array(z.string().trim().min(1).max(191)).max(20).optional(),
  supervisors: z.number().int().min(0).max(20).default(1), companionCount: z.number().int().min(0).max(20).optional(),
  durationMinutes: z.number().int().min(30).max(1440).refine((value) => value % 30 === 0, 'Duration must be in 30-minute increments.'), advanceMinor: z.number().int().safe().min(0).default(0),
  paymentMethod: method.default('cash'), membershipId: id.optional().nullable(),
}).strict();
const extensionInput = z.object({ extraMinutes: z.number().int().min(30).max(1440).refine((value) => value % 30 === 0, 'Extensions must be in 30-minute increments.') }).strict();
const checkoutInput = z.object({ paymentMethod: method.default('cash') }).strict();
const refundInput = z.object({ amountMinor: z.number().int().safe().positive(), method: method.default('cash'), reason: z.string().trim().min(2).max(500) }).strict();

type TicketRow = Record<string, any>;
function ticketView(row: TicketRow) {
  const receiptSnapshot = fromJson<any>(row.receipt_snapshot_json, null);
  return {
    id: row.id, code: Number(row.code), dailyNumber: row.daily_number == null ? null : Number(row.daily_number), businessDate: row.business_date || null,
    ticketNumber: row.daily_number == null ? Number(row.code) : Number(row.daily_number), invoiceNumber: row.invoice_number || null, childName: row.child_name, childAge: row.child_age == null ? null : Number(row.child_age), parentName: row.parent_name, parentPhone: row.parent_phone,
    customerId: row.customer_id, siblings: Number(row.siblings), siblingNames: fromJson(row.sibling_names_json, []), supervisors: Number(row.supervisors), companionCount: row.companion_count == null ? Number(row.supervisors) : Number(row.companion_count),
    durationMinutes: Number(row.duration_minutes), startedAt: row.started_at, expectedEndAt: row.expected_end_at, expirationNotifiedAt: row.expiration_notified_at,
    checkedOutAt: row.checked_out_at, status: row.status, baseMinor: Number(row.base_minor), discountMinor: Number(row.discount_minor),
    totalMinor: Number(row.total_minor), paidMinor: Number(row.paid_minor), currency: row.currency,
    membershipId: row.membership_id, shiftId: row.shift_id, overtimeBilledIntervals: Number(row.overtime_billed_intervals || 0), pricingSnapshot: fromJson(row.pricing_snapshot, {}), receiptSnapshot, notes: String(receiptSnapshot?.notes || ''),
  };
}
function buildTicketReceiptSnapshot(row: TicketRow, changes: Record<string, any> = {}) {
  const prior = fromJson<any>(row.receipt_snapshot_json, {});
  const pricing = fromJson<any>(row.pricing_snapshot, {});
  const totalMinor = Number(row.total_minor);
  const paidMinor = Number(row.paid_minor);
  return {
    ...prior,
    ticketNumber: row.daily_number == null ? prior.ticketNumber ?? Number(row.code) : Number(row.daily_number),
    dailyNumber: row.daily_number == null ? null : Number(row.daily_number),
    invoiceNumber: row.invoice_number || prior.invoiceNumber || null,
    businessDate: row.business_date || prior.businessDate || null,
    childName: row.child_name || prior.childName || '',
    childAge: row.child_age == null ? prior.childAge ?? null : Number(row.child_age),
    parentName: row.parent_name || prior.parentName || '',
    parentPhone: row.parent_phone || prior.parentPhone || '',
    siblings: Number(row.siblings ?? prior.siblings ?? 0),
    siblingNames: fromJson(row.sibling_names_json, prior.siblingNames || []),
    supervisors: Number(row.supervisors ?? prior.supervisors ?? 0),
    companionCount: row.companion_count == null ? prior.companionCount ?? null : Number(row.companion_count),
    durationMinutes: Number(row.duration_minutes),
    startedAt: row.started_at || prior.startedAt || null,
    expectedEndAt: row.expected_end_at || prior.expectedEndAt || null,
    checkedOutAt: row.checked_out_at || null,
    status: row.status,
    baseMinor: Number(row.base_minor),
    discountMinor: Number(row.discount_minor),
    totalMinor,
    paidMinor,
    amountDueMinor: Math.max(0, totalMinor - paidMinor),
    currency: String(row.currency || prior.currency || 'EGP'),
    overtimeBilledIntervals: Number(row.overtime_billed_intervals || 0),
    taxableMinor: Number(prior.taxableMinor ?? pricing.taxableMinor ?? totalMinor),
    vatEnabled: Boolean(prior.vatEnabled ?? pricing.vatEnabled ?? false),
    vatPercent: Number(prior.vatPercent ?? pricing.vatPercent ?? 14),
    vatMinor: Number(prior.vatMinor ?? pricing.vatMinor ?? 0),
    ...changes,
  };
}
async function persistTicketReceiptSnapshot(connection: PoolConnection, row: TicketRow, changes: Record<string, any> = {}) {
  const snapshot = buildTicketReceiptSnapshot(row, changes);
  const serialized = JSON.stringify(snapshot);
  await connection.execute('UPDATE kids_tickets SET receipt_snapshot_json=? WHERE id=?', [serialized, row.id]);
  row.receipt_snapshot_json = serialized;
  return snapshot;
}
async function ticketById(connection: PoolConnection, ticketId: string) {
  const [rows] = await connection.execute<TicketRow[]>('SELECT * FROM kids_tickets WHERE id = ? FOR UPDATE', [ticketId]);
  return rows[0];
}
async function activeShift(connection: PoolConnection, area = 'kids') {
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT id,currency FROM shifts WHERE area = ? AND status = \'open\' ORDER BY opened_at DESC LIMIT 1 FOR UPDATE', [area]);
  return rows[0] ? { id: String(rows[0].id), currency: String(rows[0].currency) } : undefined;
}
async function currentConfig(connection: PoolConnection): Promise<PricingConfig> {
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT currency, timezone, interval_minutes, interval_rates, promotions, membership_enabled, membership_discount_percent, sibling_discount_percent, companion_free_count, companion_fee_minor, overtime_grace_minutes, overtime_half_hour_minor,kids_vat_enabled,kids_vat_percent,version FROM pricing_config WHERE id = 1');
  if (!rows[0]) throw new Error('Kids pricing is not configured.');
  const row = rows[0];
  return {
    currency: String(row.currency), timezone: String(row.timezone), intervalMinutes: Number(row.interval_minutes),
    intervalRates: fromJson(row.interval_rates, []), promotions: fromJson(row.promotions, []),
    membershipEnabled: Boolean(row.membership_enabled), membershipDiscountPercent: Number(row.membership_discount_percent),
    siblingDiscountPercent: Number(row.sibling_discount_percent ?? 10), companionFreeCount: Number(row.companion_free_count ?? 1), companionFeeMinor: Number(row.companion_fee_minor ?? 5000),
    overtimeGraceMinutes: Number(row.overtime_grace_minutes ?? 15), overtimeHalfHourMinor: row.overtime_half_hour_minor == null ? null : Number(row.overtime_half_hour_minor),
    kidsVatEnabled: Boolean(row.kids_vat_enabled), kidsVatPercent: Number(row.kids_vat_percent ?? 14), version: Number(row.version),
  };
}
async function validMembership(connection: PoolConnection, membershipId: string, customerId?: string | null, checkUsageLimit = true) {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT m.id, m.customer_id, m.plan_id, m.starts_at, m.expires_at, m.status, m.uses_count, m.plan_snapshot
     FROM memberships m
     WHERE m.id = ? FOR UPDATE`, [membershipId],
  );
  const member = rows[0];
  if (!member || member.status !== 'active' || new Date(member.starts_at).getTime() > Date.now() || new Date(member.expires_at).getTime() <= Date.now()) throw Object.assign(new Error('Membership is not currently eligible.'), { status: 409, code: 'membership_ineligible' });
  if (customerId && member.customer_id !== customerId) throw Object.assign(new Error('Membership does not belong to this customer.'), { status: 400, code: 'membership_customer_mismatch' });
  const terms = fromJson<any>(member.plan_snapshot, {});
  const usageLimit = terms.usageLimit === null || terms.usageLimit === undefined ? null : Number(terms.usageLimit);
  if (checkUsageLimit && usageLimit !== null && Number(member.uses_count) >= usageLimit) throw Object.assign(new Error('Membership usage limit has been reached.'), { status: 409, code: 'membership_limit_reached' });
  return { ...member, discount_percent: Number(terms.discountPercent), covered_children: Number(terms.coveredChildren || 1), usage_limit: usageLimit, plan_terms: terms };
}
function idempotencyForPayment(key: string, suffix: string) { return createHash('sha256').update(`${key}:${suffix}`).digest('hex'); }
async function allocateDailyTicketNumber(connection: PoolConnection, businessDate: string) {
  await connection.execute('INSERT INTO kids_daily_sequences (business_date,last_number) VALUES (?,0) ON CONFLICT (business_date) DO NOTHING', [businessDate]);
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT last_number FROM kids_daily_sequences WHERE business_date=? FOR UPDATE', [businessDate]);
  if (!rows[0]) throw new Error('Could not lock the Kids Area daily ticket sequence.');
  const next = Number(rows[0].last_number) + 1;
  if (!Number.isSafeInteger(next) || next > 4294967295) throw new Error('The daily ticket sequence is outside the supported range.');
  await connection.execute('UPDATE kids_daily_sequences SET last_number=? WHERE business_date=?', [next, businessDate]);
  return next;
}

function quoteGroup(config: PricingConfig, durationMinutes: number, headCount: number, member: any | null, companionCount = 1) {
  const coveredChildren = member ? Math.min(headCount, Number(member.covered_children || 1)) : 0;
  const regular = calculateKidsPrice({ config, durationMinutes, isMember: false });
  const memberConfig = member ? { ...config, membershipDiscountPercent: Number(member.discount_percent) } : config;
  const memberQuote = coveredChildren ? calculateKidsPrice({ config: memberConfig, durationMinutes, isMember: true }) : null;
  const primaryCovered = coveredChildren > 0;
  const coveredSiblingCount = Math.min(Math.max(0, headCount - 1), Math.max(0, coveredChildren - (primaryCovered ? 1 : 0)));
  const regularSiblingCount = Math.max(0, headCount - 1 - coveredSiblingCount);
  const primaryQuote = primaryCovered ? memberQuote! : regular;
  const baseChildren = primaryQuote.baseMinor + (memberQuote?.baseMinor || 0) * coveredSiblingCount + regular.baseMinor * regularSiblingCount;
  const beforeSiblingDiscount = primaryQuote.taxableMinor + (memberQuote?.taxableMinor || 0) * coveredSiblingCount + regular.taxableMinor * regularSiblingCount;
  const siblingDiscountPercent = Number(config.siblingDiscountPercent ?? 10);
  const siblingBeforeDiscount = (memberQuote?.taxableMinor || 0) * coveredSiblingCount + regular.taxableMinor * regularSiblingCount;
  const siblingDiscountMinor = Math.min(siblingBeforeDiscount, Math.round(siblingBeforeDiscount * siblingDiscountPercent / 100));
  const companionFreeCount = Number(config.companionFreeCount ?? 1);
  const companionFeeMinor = Number(config.companionFeeMinor ?? 5000);
  const companionChargeMinor = Math.max(0, companionCount - companionFreeCount) * companionFeeMinor;
  const baseMinor = baseChildren + companionChargeMinor;
  const taxableMinor = Math.max(0, beforeSiblingDiscount - siblingDiscountMinor + companionChargeMinor);
  const vatEnabled = Boolean(config.kidsVatEnabled);
  const vatPercent = Number(config.kidsVatPercent ?? 14);
  const vatMinor = vatEnabled ? Math.round(taxableMinor * vatPercent / 100) : 0;
  const totalMinor = taxableMinor + vatMinor;
  if (!Number.isSafeInteger(baseMinor) || !Number.isSafeInteger(totalMinor)) throw new Error('Group ticket total exceeds the supported money range.');
  const appliedById = new Map<string, { id: string; name: string; kind: string; discountMinor: number; headCount: number }>();
  for (const [quote, count] of [[primaryQuote, 1], [memberQuote, coveredSiblingCount], [regular, regularSiblingCount]] as const) {
    if (!quote || !count) continue;
    for (const applied of quote.applied) {
      const existing = appliedById.get(applied.id);
      if (existing) { existing.discountMinor += applied.discountMinor * count; existing.headCount += count; }
      else appliedById.set(applied.id, { ...applied, discountMinor: applied.discountMinor * count, headCount: count });
    }
  }
  if (siblingDiscountMinor > 0) appliedById.set('sibling-discount', { id: 'sibling-discount', name: 'Sibling discount', kind: 'sibling_percent', discountMinor: siblingDiscountMinor, headCount: headCount - 1 });
  return {
    ...regular, baseMinor, taxableMinor, vatEnabled, vatPercent, vatMinor, totalMinor, discountMinor: baseMinor - taxableMinor,
    applied: [...appliedById.values()], headCount, coveredChildren, siblingCount: headCount - 1, siblingDiscountPercent, siblingDiscountMinor,
    companionCount, companionFreeCount, companionFeeMinor, companionChargeMinor,
    perHeadQuote: regular, memberPerHeadQuote: memberQuote,
    membershipTerms: member ? { planId: member.plan_id, planName: member.plan_terms?.name || '', discountPercent: Number(member.discount_percent), coveredChildren: Number(member.covered_children), usageLimit: member.usage_limit } : null,
  };
}

async function processOvertime(connection: PoolConnection, ticket: TicketRow, actorId: string, now: Date) {
  if (ticket.status !== 'active') return { ticket, events: [] as any[] };
  const snapshot = fromJson<any>(ticket.pricing_snapshot, {});
  const config = snapshot.pricingConfig as PricingConfig | undefined;
  if (!config) throw new Error('Historical ticket pricing snapshot is incomplete; manager review is required before overtime billing.');
  const scheduledEnd = new Date(ticket.expected_end_at).getTime();
  if (!Number.isFinite(scheduledEnd) || now.getTime() < scheduledEnd) return { ticket, events: [] as any[] };
  const graceMinutes = Number(config.overtimeGraceMinutes ?? 15);
  const elapsedAfterGrace = now.getTime() - scheduledEnd - graceMinutes * 60_000;
  const dueIntervals = elapsedAfterGrace <= 0 ? 0 : Math.ceil(elapsedAfterGrace / 1_800_000);
  const billedIntervals = Number(ticket.overtime_billed_intervals || 0);
  const events: any[] = [];
  if (!ticket.expiration_notified_at) {
    await connection.execute('UPDATE kids_tickets SET expiration_notified_at=?,updated_by=? WHERE id=? AND expiration_notified_at IS NULL', [now, actorId, ticket.id]);
    events.push(await writeEvent(connection, actorId, 'ticket', String(ticket.id), 'expired', { id: ticket.id, ticketNumber: ticket.daily_number == null ? Number(ticket.code) : Number(ticket.daily_number), childName: ticket.child_name, expectedEndAt: ticket.expected_end_at, graceMinutes }, ['management', 'kids_cashier']));
  }
  if (dueIntervals > billedIntervals) {
    const rateRow = (config.intervalRates || []).filter((rate) => rate.enabled !== false && rate.interval === 1).at(-1);
    if (!rateRow) throw new Error('No first interval price is available to calculate overtime. Manager review is required.');
    const rateMinor = config.overtimeHalfHourMinor == null ? Math.round(Number(rateRow.priceMinor) * 30 / Number(config.intervalMinutes)) : Number(config.overtimeHalfHourMinor);
    const count = dueIntervals - billedIntervals;
    const addedMinor = count * rateMinor;
    if (!Number.isSafeInteger(rateMinor) || rateMinor < 0 || !Number.isSafeInteger(addedMinor) || !Number.isSafeInteger(Number(ticket.total_minor) + addedMinor)) throw new Error('Overtime charge exceeds the supported money range.');
    for (let interval = billedIntervals + 1; interval <= dueIntervals; interval++) {
      await connection.execute('INSERT INTO ticket_overtime_charges (id,ticket_id,interval_number,amount_minor,currency,grace_minutes,snapshot_json,created_by) VALUES (?,?,?,?,?,?,?,?)', [randomUUID(), ticket.id, interval, rateMinor, ticket.currency, graceMinutes, JSON.stringify({ overtimeHalfHourMinor: rateMinor, intervalMinutes: 30, pricingVersion: config.version, expectedEndAt: ticket.expected_end_at, graceMinutes }), actorId]);
    }
    const charges = [...(Array.isArray(snapshot.overtimeCharges) ? snapshot.overtimeCharges : []), { fromInterval: billedIntervals + 1, toInterval: dueIntervals, intervals: count, amountMinor: addedMinor, halfHourMinor: rateMinor, appliedAt: now.toISOString(), graceMinutes, pricingVersion: config.version }];
    const nextSnapshot = { ...snapshot, overtimeCharges: charges };
    await connection.execute('UPDATE kids_tickets SET total_minor=total_minor+?,base_minor=base_minor+?,overtime_billed_intervals=?,pricing_snapshot=?,updated_by=? WHERE id=?', [addedMinor, addedMinor, dueIntervals, JSON.stringify(nextSnapshot), actorId, ticket.id]);
    await writeAudit(connection, actorId, 'ticket.overtime_billed', 'ticket', String(ticket.id), { billedIntervals, totalMinor: Number(ticket.total_minor) }, { billedIntervals: dueIntervals, addedIntervals: count, addedMinor, graceMinutes, halfHourMinor: rateMinor });
    events.push(await writeEvent(connection, actorId, 'ticket', String(ticket.id), 'overtime_charged', { id: ticket.id, ticketNumber: ticket.daily_number == null ? Number(ticket.code) : Number(ticket.daily_number), childName: ticket.child_name, intervals: count, billedIntervals: dueIntervals, addedMinor, currency: ticket.currency, graceMinutes, halfHourMinor: rateMinor }, ['management', 'kids_cashier']));
  }
  if (!events.length) return { ticket, events };
  const [updated] = await connection.execute<TicketRow[]>('SELECT * FROM kids_tickets WHERE id=?', [ticket.id]);
  const updatedPricing = fromJson<any>(updated[0].pricing_snapshot, {});
  await persistTicketReceiptSnapshot(connection, updated[0], { overtimeCharges: updatedPricing.overtimeCharges || [] });
  return { ticket: updated[0], events };
}

async function sweepOvertime(connection: PoolConnection, actorId: string, now: Date) {
  const [rows] = await connection.execute<TicketRow[]>('SELECT * FROM kids_tickets WHERE status=\'active\' AND expected_end_at<=? ORDER BY expected_end_at ASC LIMIT 250 FOR UPDATE', [now]);
  const events: any[] = []; let updated = 0;
  for (const row of rows) {
    const result = await processOvertime(connection, row, actorId, now);
    events.push(...result.events);
    if (result.events.length) updated++;
  }
  return { events, updated };
}

kidsRouter.get('/api/kids/tickets', kidsUser, async (req, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : 'active';
    const allowed = ['active', 'checked_out', 'cancelled', 'refunded', 'all'];
    if (!allowed.includes(status)) return res.status(400).json({ error: 'invalid_status' });
    const [rows] = await pool.execute<TicketRow[]>(
      `SELECT * FROM kids_tickets ${status === 'all' ? '' : 'WHERE status = ?'} ORDER BY started_at DESC LIMIT 250`,
      status === 'all' ? [] : [status],
    );
    return res.json({ tickets: rows.map(ticketView) });
  } catch (error) { next(error); }
});

kidsRouter.patch('/api/kids/tickets/:id/notes', kidsUser, async (req, res, next) => {
  try {
    const ticketId = typeof req.params.id === 'string' ? req.params.id : '';
    const parsed = z.object({ notes: z.string().trim().max(2000) }).strict().safeParse(req.body);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ticketId) || !parsed.success) {
      return res.status(400).json({ error: 'invalid_ticket_notes' });
    }
    let key: string;
    try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
    const actor = userOf(req);
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'kids.ticket.notes');
      if (duplicate) return { response: duplicate, event: null };
      const ticket = await ticketById(connection, ticketId);
      if (!ticket) throw Object.assign(new Error('Ticket was not found.'), { status: 404, code: 'ticket_not_found' });
      const before = ticketView(ticket);
      const snapshot = await persistTicketReceiptSnapshot(connection, ticket, { notes: parsed.data.notes });
      const response = { ticket: ticketView(ticket), notes: parsed.data.notes };
      const event = await writeEvent(connection, actor.id, 'ticket', ticketId, 'notes_updated', { id: ticketId, notes: parsed.data.notes }, ['management', 'kids_cashier']);
      await writeAudit(connection, actor.id, 'ticket.notes_updated', 'ticket', ticketId, { notes: before.notes }, { notes: parsed.data.notes });
      await saveIdempotent(connection, key, actor.id, 'kids.ticket.notes', response);
      return { response, event, snapshot };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message });
    return next(error);
  }
});

kidsRouter.get('/api/kids/pricing', kidsUser, async (_req, res, next) => {
  try {
    const [rows] = await pool.query<RowDataPacket[]>('SELECT currency, timezone, interval_minutes, interval_rates, promotions, membership_enabled, membership_discount_percent, sibling_discount_percent, companion_free_count, companion_fee_minor, overtime_grace_minutes, overtime_half_hour_minor,kids_vat_enabled,kids_vat_percent,version FROM pricing_config WHERE id = 1');
    const row = rows[0];
    if (!row) return res.status(503).json({ error: 'pricing_unavailable' });
    return res.json({ config: { currency: row.currency, timezone: row.timezone, intervalMinutes: Number(row.interval_minutes), intervalRates: fromJson(row.interval_rates, []), promotions: fromJson(row.promotions, []), membershipEnabled: Boolean(row.membership_enabled), membershipDiscountPercent: Number(row.membership_discount_percent), siblingDiscountPercent: Number(row.sibling_discount_percent ?? 10), companionFreeCount: Number(row.companion_free_count ?? 1), companionFeeMinor: Number(row.companion_fee_minor ?? 5000), overtimeGraceMinutes: Number(row.overtime_grace_minutes ?? 15), overtimeHalfHourMinor: row.overtime_half_hour_minor == null ? null : Number(row.overtime_half_hour_minor), kidsVatEnabled: Boolean(row.kids_vat_enabled), kidsVatPercent: Number(row.kids_vat_percent ?? 14), version: Number(row.version) } });
  } catch (error) { next(error); }
});

kidsRouter.post('/api/kids/overtime/sweep', kidsUser, async (req, res, next) => {
  try {
    const actor = userOf(req); const now = new Date();
    const result = await withTransaction(async (connection) => sweepOvertime(connection, actor.id, now));
    result.events.forEach(publishCommittedEvent);
    return res.json({ processed: result.updated, eventCount: result.events.length, checkedAt: now.toISOString() });
  } catch (error) { next(error); }
});

kidsRouter.post('/api/kids/tickets/preview', kidsUser, async (req, res, next) => {
  try {
    const parsed = ticketInput.pick({ durationMinutes: true, siblings: true, companionCount: true, membershipId: true, customerId: true }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'invalid_preview', details: parsed.error.issues.map((x) => x.message) });
    const config = await (async () => {
      const [rows] = await pool.query<RowDataPacket[]>('SELECT currency, timezone, interval_minutes, interval_rates, promotions, membership_enabled, membership_discount_percent, sibling_discount_percent, companion_free_count, companion_fee_minor, overtime_grace_minutes, overtime_half_hour_minor,kids_vat_enabled,kids_vat_percent,version FROM pricing_config WHERE id = 1');
      if (!rows[0]) throw new Error('Pricing is not configured.');
      const row = rows[0];
      return { currency: String(row.currency), timezone: String(row.timezone), intervalMinutes: Number(row.interval_minutes), intervalRates: fromJson(row.interval_rates, []), promotions: fromJson(row.promotions, []), membershipEnabled: Boolean(row.membership_enabled), membershipDiscountPercent: Number(row.membership_discount_percent), siblingDiscountPercent: Number(row.sibling_discount_percent ?? 10), companionFreeCount: Number(row.companion_free_count ?? 1), companionFeeMinor: Number(row.companion_fee_minor ?? 5000), overtimeGraceMinutes: Number(row.overtime_grace_minutes ?? 15), overtimeHalfHourMinor: row.overtime_half_hour_minor == null ? null : Number(row.overtime_half_hour_minor), kidsVatEnabled: Boolean(row.kids_vat_enabled), kidsVatPercent: Number(row.kids_vat_percent ?? 14), version: Number(row.version) } as PricingConfig;
    })();
    let member: any = null;
    if (parsed.data.membershipId) {
      if (!config.membershipEnabled) return res.status(409).json({ error: 'memberships_disabled' });
      const [rows] = await pool.execute<RowDataPacket[]>('SELECT id,customer_id,starts_at,expires_at,status,uses_count,plan_id,plan_snapshot FROM memberships WHERE id=? LIMIT 1', [parsed.data.membershipId]);
      const row = rows[0]; const terms = fromJson<any>(row?.plan_snapshot, {});
      const usageLimit = terms.usageLimit === null || terms.usageLimit === undefined ? null : Number(terms.usageLimit);
      if (!row || row.status !== 'active' || new Date(row.starts_at).getTime() > Date.now() || new Date(row.expires_at).getTime() <= Date.now() || usageLimit !== null && Number(row.uses_count) >= usageLimit) return res.status(409).json({ error: 'membership_ineligible' });
      if (parsed.data.customerId && row.customer_id !== parsed.data.customerId) return res.status(400).json({ error: 'membership_customer_mismatch' });
      member = { ...row, discount_percent: Number(terms.discountPercent), covered_children: Number(terms.coveredChildren || 1), usage_limit: usageLimit, plan_terms: terms };
    }
    const heads = 1 + (parsed.data.siblings || 0);
    const quote = quoteGroup(config, parsed.data.durationMinutes, heads, member, parsed.data.companionCount ?? 1);
    return res.json({ quote });
  } catch (error: any) {
    if (error?.name === 'PricingError') return res.status(409).json({ error: 'pricing_not_ready', message: error.message });
    return next(error);
  }
});

kidsRouter.post('/api/kids/tickets', kidsUser, async (req, res, next) => {
  const parsed = ticketInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_ticket', details: parsed.error.issues.map((x) => x.message) });
  if (parsed.data.siblingNames && parsed.data.siblingNames.length !== parsed.data.siblings) return res.status(400).json({ error: 'sibling_names_mismatch', message: 'Provide one name for each sibling, or omit sibling names.' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'kids.ticket.create');
      if (duplicate) return { response: duplicate, event: null, duplicate: true };
      const input = parsed.data;
      const shift = await activeShift(connection);
      if (!shift) throw Object.assign(new Error('Open the Kids Area shift before registering a ticket.'), { status: 409, code: 'kids_shift_required' });
      let customerId = input.customerId || null;
      if (customerId) {
        const [customers] = await connection.execute<RowDataPacket[]>('SELECT id FROM customers WHERE id = ? LIMIT 1', [customerId]);
        if (!customers[0]) throw Object.assign(new Error('Customer was not found.'), { status: 404, code: 'customer_not_found' });
      }
      const config = await currentConfig(connection);
      if (shift.currency !== config.currency) throw Object.assign(new Error('The open Kids Area shift uses a different currency. Close it and open a new shift after reviewing the pricing configuration.'), { status: 409, code: 'shift_currency_mismatch' });
      let member: any = null;
      if (input.membershipId) {
        if (!config.membershipEnabled) throw Object.assign(new Error('Memberships are currently disabled.'), { status: 409, code: 'memberships_disabled' });
        member = await validMembership(connection, input.membershipId, customerId);
        customerId = String(member.customer_id);
      }
      const headCount = 1 + input.siblings;
      const companionCount = input.companionCount ?? input.supervisors;
      const quoted = quoteGroup(config, input.durationMinutes, headCount, member, companionCount);
      const { totalMinor, baseMinor, discountMinor } = quoted;
      if (!Number.isSafeInteger(totalMinor) || input.advanceMinor > totalMinor) throw Object.assign(new Error('Advance payment cannot exceed the authoritative ticket total.'), { status: 400, code: 'invalid_advance' });
      const id = randomUUID();
      const now = new Date();
      const businessDate = cairoBusinessDate(now);
      const dailyNumber = await allocateDailyTicketNumber(connection, businessDate);
      const invoiceNumber = `K-${businessDate.replace(/-/g, '')}-${String(dailyNumber).padStart(4, '0')}`;
      const expected = new Date(now.getTime() + input.durationMinutes * 60000);
      const pricingSnapshot = { ...quoted, pricingConfig: config, businessDate, dailyNumber };
      await connection.execute(
        `INSERT INTO kids_tickets (id, customer_id, child_name, child_age, parent_name, parent_phone, siblings, sibling_names_json, supervisors, companion_count, business_date, daily_number, invoice_number, duration_minutes, started_at, expected_end_at, status, base_minor, discount_minor, total_minor, paid_minor, currency, pricing_snapshot, membership_id, shift_id, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, customerId, input.childName, input.childAge ?? null, input.parentName || null, input.parentPhone || null, input.siblings, JSON.stringify(input.siblingNames || []), input.supervisors, companionCount, businessDate, dailyNumber, invoiceNumber, input.durationMinutes, now, expected, baseMinor, discountMinor, totalMinor, input.advanceMinor, config.currency, JSON.stringify(pricingSnapshot), input.membershipId || null, shift.id, actor.id, actor.id],
      );
      if (input.advanceMinor > 0) await connection.execute(
        `INSERT INTO payments (id, business_type, business_id, shift_id, kind, amount_minor, currency, method, idempotency_key, created_by) VALUES (?, 'kids_ticket', ?, ?, 'payment', ?, ?, ?, ?, ?)`,
        [randomUUID(), id, shift.id, input.advanceMinor, config.currency, input.paymentMethod, idempotencyForPayment(key, 'advance'), actor.id],
      );
      if (member) await connection.execute('UPDATE memberships SET uses_count = uses_count + 1 WHERE id = ?', [member.id]);
      const receiptSnapshot = {
        schemaVersion: 1, kind: 'kids_ticket', invoiceNumber, businessDate, ticketNumber: dailyNumber,
        childName: input.childName, childAge: input.childAge ?? null, siblingNames: input.siblingNames || [],
        parentName: input.parentName || null, parentPhone: input.parentPhone || null, companionCount,
        durationMinutes: input.durationMinutes, startedAt: now.toISOString(), expectedEndAt: expected.toISOString(),
        currency: config.currency, baseMinor, discountMinor, totalMinor, paidMinor: input.advanceMinor,
        amountDueMinor: totalMinor - input.advanceMinor, paymentMethod: input.advanceMinor > 0 ? input.paymentMethod : null,
        pricingBreakdown: { applied: quoted.applied, siblingDiscountMinor: quoted.siblingDiscountMinor, companionChargeMinor: quoted.companionChargeMinor },
      };
      await connection.execute('UPDATE kids_tickets SET receipt_snapshot_json=? WHERE id=?', [JSON.stringify(receiptSnapshot), id]);
      const [createdRows] = await connection.execute<TicketRow[]>('SELECT * FROM kids_tickets WHERE id = ?', [id]);
      const ticket = { ...ticketView(createdRows[0]), receiptSnapshot };
      const event = await writeEvent(connection, actor.id, 'ticket', id, 'created', { id, code: ticket.code, ticketNumber: dailyNumber, businessDate, status: 'active', totalMinor, currency: config.currency });
      await writeAudit(connection, actor.id, 'ticket.created', 'ticket', id, null, { code: ticket.code, ticketNumber: dailyNumber, businessDate, totalMinor, currency: config.currency, durationMinutes: input.durationMinutes, headCount, siblingNames: input.siblingNames || [], companionCount, siblingDiscountMinor: quoted.siblingDiscountMinor, companionChargeMinor: quoted.companionChargeMinor });
      const response = { ticket, eventSeq: null };
      await saveIdempotent(connection, key, actor.id, 'kids.ticket.create', response);
      return { response, event, duplicate: false };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.status(result.duplicate ? 200 : 201).json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'ticket_create_failed', message: error.message });
    if (error?.name === 'PricingError') return res.status(409).json({ error: 'pricing_not_ready', message: error.message });
    return next(error);
  }
});

kidsRouter.post('/api/kids/tickets/:id/extend', kidsUser, async (req, res, next) => {
  const ticketId = id.safeParse(req.params.id); const parsed = extensionInput.safeParse(req.body);
  if (!ticketId.success || !parsed.success) return res.status(400).json({ error: 'invalid_extension' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'kids.ticket.extend');
      if (duplicate) return { response: duplicate, event: null, duplicate: true };
      let ticket = await ticketById(connection, ticketId.data);
      if (!ticket || ticket.status !== 'active') throw Object.assign(new Error('Only an active ticket can be extended.'), { status: 409, code: 'ticket_not_active' });
      const now = new Date();
      const overtime = await processOvertime(connection, ticket, actor.id, now);
      ticket = overtime.ticket;
      const snapshot = fromJson<any>(ticket.pricing_snapshot, {});
      const historicalConfig = snapshot.pricingConfig as PricingConfig | undefined;
      if (!historicalConfig) throw new Error('Historical ticket pricing snapshot is incomplete; manual manager review is required.');
      const current = await currentConfig(connection);
      const config: PricingConfig = { ...historicalConfig, membershipEnabled: current.membershipEnabled };
      const extendedMinutes = Number(ticket.duration_minutes) + parsed.data.extraMinutes;
      if (extendedMinutes > 24 * 60) throw Object.assign(new Error('Ticket duration cannot exceed 24 hours.'), { status: 400, code: 'duration_limit' });
      const headCount = Number(snapshot.headCount || 1);
      let member: any = null;
      if (ticket.membership_id && config.membershipEnabled) {
        try { member = await validMembership(connection, String(ticket.membership_id), ticket.customer_id, false); }
        catch (error: any) { if (error?.code !== 'membership_ineligible') throw error; }
      }
      const companionCount = Number(snapshot.companionCount ?? ticket.companion_count ?? 1);
      const quote = quoteGroup(config, extendedMinutes, headCount, member, companionCount);
      const computedMinor = quote.totalMinor;
      const oldMinor = Number(ticket.total_minor);
      const totalMinor = Math.max(oldMinor, computedMinor);
      const additionalMinor = totalMinor - oldMinor;
      const baseMinor = Math.max(Number(ticket.base_minor), quote.baseMinor, totalMinor);
      const discountMinor = baseMinor - totalMinor;
      const expected = new Date(new Date(ticket.expected_end_at).getTime() + parsed.data.extraMinutes * 60000);
      const extension = { at: now.toISOString(), minutes: parsed.data.extraMinutes, oldDurationMinutes: Number(ticket.duration_minutes), newDurationMinutes: extendedMinutes, oldTotalMinor: oldMinor, computedTotalMinor: computedMinor, addedMinor: additionalMinor, pricingVersion: config.version, membershipTerms: quote.membershipTerms, quote };
      const nextSnapshot = { ...snapshot, currentQuote: quote, extensions: [...(Array.isArray(snapshot.extensions) ? snapshot.extensions : []), extension] };
      await connection.execute('UPDATE kids_tickets SET duration_minutes = ?, expected_end_at = ?, base_minor = ?, discount_minor = ?, total_minor = ?, pricing_snapshot = ?, updated_by = ? WHERE id = ?', [extendedMinutes, expected, baseMinor, discountMinor, totalMinor, JSON.stringify(nextSnapshot), actor.id, ticket.id]);
      const [updatedRows] = await connection.execute<TicketRow[]>('SELECT * FROM kids_tickets WHERE id = ?', [ticket.id]);
      await persistTicketReceiptSnapshot(connection, updatedRows[0], {
        extensions: nextSnapshot.extensions,
        pricingBreakdown: { applied: quote.applied, siblingDiscountMinor: quote.siblingDiscountMinor, companionChargeMinor: quote.companionChargeMinor },
      });
      const response = { ticket: ticketView(updatedRows[0]), additionalMinor };
      const event = await writeEvent(connection, actor.id, 'ticket', ticket.id, 'extended', { id: ticket.id, extraMinutes: parsed.data.extraMinutes, totalMinor });
      await writeAudit(connection, actor.id, 'ticket.extended', 'ticket', ticket.id, { totalMinor: oldMinor }, { totalMinor, extraMinutes: parsed.data.extraMinutes });
      await saveIdempotent(connection, key, actor.id, 'kids.ticket.extend', response);
      return { response, events: [...overtime.events, event], duplicate: false };
    });
    result.events?.forEach(publishCommittedEvent);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'ticket_extend_failed', message: error.message });
    if (error?.name === 'PricingError') return res.status(409).json({ error: 'pricing_not_ready', message: error.message });
    return next(error);
  }
});

kidsRouter.post('/api/kids/tickets/:id/checkout', kidsUser, async (req, res, next) => {
  const ticketId = id.safeParse(req.params.id); const parsed = checkoutInput.safeParse(req.body);
  if (!ticketId.success || !parsed.success) return res.status(400).json({ error: 'invalid_checkout' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'kids.ticket.checkout');
      if (duplicate) return { response: duplicate, event: null, duplicate: true };
      let ticket = await ticketById(connection, ticketId.data);
      if (!ticket || ticket.status !== 'active') throw Object.assign(new Error('Ticket is not active.'), { status: 409, code: 'ticket_not_active' });
      const overtime = await processOvertime(connection, ticket, actor.id, new Date());
      ticket = overtime.ticket;
      const shift = await activeShift(connection);
      if (!shift) throw Object.assign(new Error('Open the Kids Area shift before checkout.'), { status: 409, code: 'kids_shift_required' });
      if (shift.currency !== ticket.currency) throw Object.assign(new Error('The open Kids Area shift uses a different currency. Close it and open a new shift.'), { status: 409, code: 'shift_currency_mismatch' });
      const due = Math.max(0, Number(ticket.total_minor) - Number(ticket.paid_minor));
      const now = new Date();
      if (due > 0) await connection.execute(
        `INSERT INTO payments (id, business_type, business_id, shift_id, kind, amount_minor, currency, method, idempotency_key, created_by) VALUES (?, 'kids_ticket', ?, ?, 'payment', ?, ?, ?, ?, ?)`,
        [randomUUID(), ticket.id, shift.id, due, ticket.currency, parsed.data.paymentMethod, idempotencyForPayment(key, 'checkout'), actor.id],
      );
      await connection.execute('UPDATE kids_tickets SET status = \'checked_out\', checked_out_at = ?, paid_minor = total_minor, updated_by = ? WHERE id = ?', [now, actor.id, ticket.id]);
      const [updatedRows] = await connection.execute<TicketRow[]>('SELECT * FROM kids_tickets WHERE id = ?', [ticket.id]);
      await persistTicketReceiptSnapshot(connection, updatedRows[0], { paymentMethod: parsed.data.paymentMethod });
      const response = { ticket: ticketView(updatedRows[0]), settledMinor: due };
      const event = await writeEvent(connection, actor.id, 'ticket', ticket.id, 'checked_out', { id: ticket.id, status: 'checked_out', paidMinor: Number(ticket.total_minor) });
      await writeAudit(connection, actor.id, 'ticket.checked_out', 'ticket', ticket.id, { status: ticket.status }, { status: 'checked_out', settledMinor: due });
      await saveIdempotent(connection, key, actor.id, 'kids.ticket.checkout', response);
      return { response, events: [...overtime.events, event], duplicate: false };
    });
    result.events?.forEach(publishCommittedEvent);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'ticket_checkout_failed', message: error.message });
    return next(error);
  }
});

kidsRouter.post('/api/kids/tickets/:id/refund', requireUser(['management']), async (req, res, next) => {
  const ticketId = id.safeParse(req.params.id); const parsed = refundInput.safeParse(req.body);
  if (!ticketId.success || !parsed.success) return res.status(400).json({ error: 'invalid_refund' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'kids.ticket.refund');
      if (duplicate) return { response: duplicate, event: null, duplicate: true };
      const ticket = await ticketById(connection, ticketId.data);
      if (!ticket || ticket.status === 'refunded' || parsed.data.amountMinor > Number(ticket.paid_minor)) throw Object.assign(new Error('Refund exceeds the amount paid or ticket is already refunded.'), { status: 409, code: 'invalid_refund_amount' });
      const shift = await activeShift(connection);
      if (parsed.data.method === 'cash' && (!shift || shift.currency !== ticket.currency)) throw Object.assign(new Error('Open a Kids Area shift using the ticket currency before issuing a cash refund.'), { status: 409, code: 'kids_shift_required' });
      const shiftId = shift && shift.currency === ticket.currency ? shift.id : null;
      await connection.execute(
        `INSERT INTO payments (id, business_type, business_id, shift_id, kind, amount_minor, currency, method, idempotency_key, created_by) VALUES (?, 'kids_ticket', ?, ?, 'refund', ?, ?, ?, ?, ?)`,
        [randomUUID(), ticket.id, shiftId || null, parsed.data.amountMinor, ticket.currency, parsed.data.method, idempotencyForPayment(key, 'refund'), actor.id],
      );
      const newPaid = Number(ticket.paid_minor) - parsed.data.amountMinor;
      const newStatus = newPaid === 0 ? 'refunded' : ticket.status;
      await connection.execute('UPDATE kids_tickets SET paid_minor = ?, status = ?, updated_by = ? WHERE id = ?', [newPaid, newStatus, actor.id, ticket.id]);
      const [updatedRows] = await connection.execute<TicketRow[]>('SELECT * FROM kids_tickets WHERE id = ?', [ticket.id]);
      const response = { ticket: ticketView(updatedRows[0]), refundedMinor: parsed.data.amountMinor };
      const event = await writeEvent(connection, actor.id, 'ticket', ticket.id, 'refunded', { id: ticket.id, status: newStatus, refundedMinor: parsed.data.amountMinor });
      await writeAudit(connection, actor.id, 'ticket.refunded', 'ticket', ticket.id, { paidMinor: Number(ticket.paid_minor), status: ticket.status }, { paidMinor: newPaid, status: newStatus, amountMinor: parsed.data.amountMinor, reason: parsed.data.reason });
      await saveIdempotent(connection, key, actor.id, 'kids.ticket.refund', response);
      return { response, event, duplicate: false };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'ticket_refund_failed', message: error.message });
    return next(error);
  }
});

// The original exposes POST preview only. Also honor the requested GET form,
// with query values parsed using the same strict input schema.
const previewPost = routes.find(route => route.pattern === '/api/kids/tickets/preview')!;
routes.push({ method: 'GET', pattern: '/api/kids/tickets/preview', handler: async ({ request, params }) => {
  const input: Record<string, unknown> = {};
  for (const [key, value] of new URL(request.url).searchParams) {
    input[key] = ['durationMinutes', 'siblings', 'companionCount'].includes(key) ? Number(value) : value;
  }
  const forwarded = new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(input) });
  return previewPost.handler({ request: forwarded, params });
} });
// Literal preview is intentionally registered before the parameterized GET.
routes.push({ method: 'GET', pattern: '/api/kids/tickets/:id', handler: async ({ request, params }) => {
  await authenticate(request, kidsUser);
  const parsed = id.safeParse(params.id);
  if (!parsed.success) return json({ error: 'invalid_ticket' }, 400);
  const found = await rows('SELECT * FROM kids_tickets WHERE id = ?', [parsed.data]);
  if (!found[0]) return json({ error: 'ticket_not_found' }, 404);
  return json({ ticket: ticketView(found[0]) });
} });
