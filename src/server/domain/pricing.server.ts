export type IntervalRate = { interval: number; priceMinor: number; enabled?: boolean };
export type Promotion = {
  id: string; name: string; description?: string; enabled: boolean; priority: number;
  kind: 'percent' | 'fixed' | 'fixed_price' | 'free_additional_intervals';
  value: number; weekdays: number[]; startDate?: string; endDate?: string;
  startTime?: string; endTime?: string; minMinutes?: number; maxMinutes?: number;
  members: 'any' | 'members' | 'non_members'; stacking: 'exclusive' | 'stack';
};
export type PricingConfig = {
  currency: string; timezone: string; intervalMinutes: number;
  intervalRates: IntervalRate[]; promotions: Promotion[];
  membershipEnabled: boolean; membershipDiscountPercent: number; version: number;
  siblingDiscountPercent?: number; companionFreeCount?: number; companionFeeMinor?: number;
  overtimeGraceMinutes?: number; overtimeHalfHourMinor?: number | null;
};
export type PricingSnapshot = {
  currency: string; timezone: string; configVersion: number; durationMinutes: number;
  baseMinor: number; discountMinor: number; totalMinor: number; applied: Array<{ id: string; name: string; kind: string; discountMinor: number }>;
};

export class PricingError extends Error { constructor(message: string) { super(message); this.name = 'PricingError'; } }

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

export function validatePricingConfig(config: PricingConfig): string[] {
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

export function calculateKidsPrice(input: { config: PricingConfig; durationMinutes: number; at?: Date; isMember?: boolean }): PricingSnapshot {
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
  total = Math.max(0, Math.round(total));
  return { currency: config.currency, timezone: config.timezone, configVersion: config.version, durationMinutes: duration, baseMinor: base, discountMinor: base - total, totalMinor: total, applied };
}
