import { z } from 'zod';
import { fromJson, withTransaction } from '@/server/db.server';
import { validatePricingConfig, type PricingConfig } from '@/server/domain/pricing.server';
import { HttpError, findIdempotent, lockAppState, requiredIdempotencyKey, requireUser, saveIdempotent, writeAudit, writeEvent } from '@/server/http.server';
import type { ApiRoute } from './router.server';

const weekday = z.number().int().min(0).max(6);
const promotion = z.object({
  id: z.string().min(1).max(64), name: z.string().trim().min(1).max(120), description: z.string().trim().max(500).optional(),
  enabled: z.boolean(), priority: z.number().int().min(0).max(10000), kind: z.enum(['percent', 'fixed', 'fixed_price', 'free_additional_intervals']),
  value: z.number().finite().min(0), weekdays: z.array(weekday).max(7), startDate: z.string().optional(), endDate: z.string().optional(),
  startTime: z.string().optional(), endTime: z.string().optional(), minMinutes: z.number().int().optional(), maxMinutes: z.number().int().optional(),
  members: z.enum(['any', 'members', 'non_members']), stacking: z.enum(['exclusive', 'stack']),
}).strict();
const configBody = z.object({
  expectedVersion: z.number().int().min(1), currency: z.string().regex(/^[A-Z]{3}$/), timezone: z.string().min(1).max(64),
  intervalMinutes: z.number().int().min(1).max(1440),
  intervalRates: z.array(z.object({ interval: z.number().int().min(1).max(500), priceMinor: z.number().int().min(0), enabled: z.boolean().optional() }).strict()).max(500),
  promotions: z.array(promotion).max(100), membershipEnabled: z.boolean(), membershipDiscountPercent: z.number().min(0).max(100),
  siblingDiscountPercent: z.number().min(0).max(100).optional(), companionFreeCount: z.number().int().min(0).max(20).optional(),
  companionFeeMinor: z.number().int().min(0).optional(), overtimeGraceMinutes: z.number().int().min(0).max(120).optional(),
  overtimeHalfHourMinor: z.number().int().min(0).nullable().optional(),
}).strict();

export const routes: ApiRoute[] = [
  {
    method: 'PUT',
    pattern: '/api/kids/pricing',
    handler: async ({ request }) => {
      const actor = await requireUser(request, ['management']);
      const body = await request.json().catch(() => null) as unknown;
      const parsed = configBody.safeParse(body);
      if (!parsed.success) throw new HttpError(400, 'invalid_pricing_config', 'Invalid pricing configuration.', parsed.error.issues.map((x) => x.message));
      const input = parsed.data;
      const key = requiredIdempotencyKey(request);
      try {
        const result = await withTransaction(async (connection) => {
          await lockAppState(connection);
          const duplicate = await findIdempotent<{ config: PricingConfig }>(connection, key, actor.id, 'pricing.update');
          if (duplicate) return { response: duplicate };
          const row = await connection.first<Record<string, unknown>>('SELECT currency,timezone,interval_minutes,interval_rates,promotions,membership_enabled,membership_discount_percent,sibling_discount_percent,companion_free_count,companion_fee_minor,overtime_grace_minutes,overtime_half_hour_minor,version FROM pricing_config WHERE id=1 FOR UPDATE');
          if (!row || Number(row.version) !== input.expectedVersion) throw new HttpError(409, 'pricing_version_conflict', 'Pricing changed on another device; refresh before saving.');
          const current = { siblingDiscountPercent: Number(row.sibling_discount_percent ?? 10), companionFreeCount: Number(row.companion_free_count ?? 1), companionFeeMinor: Number(row.companion_fee_minor ?? 5000), overtimeGraceMinutes: Number(row.overtime_grace_minutes ?? 15), overtimeHalfHourMinor: row.overtime_half_hour_minor === null || row.overtime_half_hour_minor === undefined ? null : Number(row.overtime_half_hour_minor) };
          const config: PricingConfig = { ...input, ...current, siblingDiscountPercent: input.siblingDiscountPercent ?? current.siblingDiscountPercent, companionFreeCount: input.companionFreeCount ?? current.companionFreeCount, companionFeeMinor: input.companionFeeMinor ?? current.companionFeeMinor, overtimeGraceMinutes: input.overtimeGraceMinutes ?? current.overtimeGraceMinutes, overtimeHalfHourMinor: input.overtimeHalfHourMinor === undefined ? current.overtimeHalfHourMinor : input.overtimeHalfHourMinor, version: input.expectedVersion + 1 };
          const errors = validatePricingConfig(config);
          if (!config.intervalRates.some((x) => x.interval === 1 && x.enabled !== false)) errors.push('Configure an enabled price for the first interval.');
          if (errors.length) throw new HttpError(400, 'pricing_validation_failed', errors.join(' '), errors);
          const before = { currency: row.currency, timezone: row.timezone, intervalMinutes: Number(row.interval_minutes), intervalRates: fromJson(row.interval_rates, []), promotions: fromJson(row.promotions, []), membershipEnabled: Boolean(row.membership_enabled), membershipDiscountPercent: Number(row.membership_discount_percent), ...current, version: Number(row.version) };
          await connection.execute('UPDATE pricing_config SET currency=?,timezone=?,interval_minutes=?,interval_rates=?,promotions=?,membership_enabled=?,membership_discount_percent=?,sibling_discount_percent=?,companion_free_count=?,companion_fee_minor=?,overtime_grace_minutes=?,overtime_half_hour_minor=?,version=? WHERE id=1', [config.currency, config.timezone, config.intervalMinutes, JSON.stringify(config.intervalRates), JSON.stringify(config.promotions), config.membershipEnabled, config.membershipDiscountPercent, config.siblingDiscountPercent ?? 10, config.companionFreeCount ?? 1, config.companionFeeMinor ?? 5000, config.overtimeGraceMinutes ?? 15, config.overtimeHalfHourMinor ?? null, config.version]);
          await connection.execute('UPDATE app_state SET memberships_enabled=?,pricing_version=pricing_version+1 WHERE id=1', [config.membershipEnabled]);
          await writeAudit(connection, actor.id, 'pricing.updated', 'pricing', '1', before, config);
          await writeEvent(connection, actor.id, 'pricing', '1', 'updated', { version: config.version, currency: config.currency, membershipEnabled: config.membershipEnabled });
          const response = { config };
          await saveIdempotent(connection, key, actor.id, 'pricing.update', response);
          return { response };
        });
        return Response.json(result.response satisfies unknown as unknown);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        console.error('[playpause-api]', error);
        throw new HttpError(500, 'pricing_update_failed', 'Unexpected server error.');
      }
    },
  },
];
