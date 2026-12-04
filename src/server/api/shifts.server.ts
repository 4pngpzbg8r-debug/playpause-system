import { randomUUID } from 'node:crypto';
import { first, rows, withTransaction } from '../db.server';
import type { ApiRoute } from './router.server';
import {
  findIdempotent,
  HttpError,
  json,
  lockAppState,
  readJson,
  requiredIdempotencyKey,
  requireUser,
  saveIdempotent,
  writeAudit,
  writeEvent,
} from '../http.server';
import type { Role } from '../http.server';

type Area = 'kids' | 'cafe';

function roleArea(role: Role): Area | null {
  return role === 'kids_cashier' ? 'kids' : role === 'cafe_cashier' ? 'cafe' : null;
}

function allowedArea(role: Role, area: unknown): area is Area {
  return (area === 'kids' || area === 'cafe') && (!roleArea(role) || roleArea(role) === area);
}

function shiftAudience(area: Area): Role[] {
  return area === 'kids' ? ['management', 'kids_cashier'] : ['management', 'cafe_cashier'];
}

function shiftPayload(row: Record<string, any>) {
  return {
    id: row.id,
    area: row.area,
    status: row.status,
    currency: row.currency,
    openedBy: row.opened_by,
    closedBy: row.closed_by,
    openingFloatMinor: Number(row.opening_float_minor),
    expectedMinor: Number(row.expected_minor),
    actualMinor: row.actual_minor === null ? null : Number(row.actual_minor),
    varianceMinor: row.variance_minor === null ? null : Number(row.variance_minor),
    expectedInstapayMinor: Number(row.expected_instapay_minor || 0),
    actualInstapayMinor: row.actual_instapay_minor == null ? null : Number(row.actual_instapay_minor),
    instapayVarianceMinor: row.instapay_variance_minor == null ? null : Number(row.instapay_variance_minor),
    openedAt: row.opened_at,
    closedAt: row.closed_at,
  };
}

function calculateShiftTotals(input: {
  openingFloatMinor: number;
  cashNetMinor: number;
  cashMovementNetMinor: number;
  instapayNetMinor: number;
}): { expectedCashMinor: number; expectedInstapayMinor: number } {
  if (!Object.values(input).every(Number.isSafeInteger) || input.openingFloatMinor < 0) {
    throw new RangeError('Shift payment total is outside the supported integer range.');
  }
  const expectedCashMinor = input.openingFloatMinor + input.cashNetMinor + input.cashMovementNetMinor;
  const expectedInstapayMinor = input.instapayNetMinor;
  if (
    !Number.isSafeInteger(expectedCashMinor) ||
    !Number.isSafeInteger(expectedInstapayMinor) ||
    expectedCashMinor < 0 ||
    expectedInstapayMinor < 0
  ) {
    throw new RangeError('Shift expected balance is outside the supported range.');
  }
  return { expectedCashMinor, expectedInstapayMinor };
}

function shiftVarianceMinor(expectedMinor: number, actualMinor: number): number {
  if (![expectedMinor, actualMinor].every(Number.isSafeInteger) || expectedMinor < 0 || actualMinor < 0) {
    throw new RangeError('Shift actual and expected values must be non-negative safe integers.');
  }
  const varianceMinor = actualMinor - expectedMinor;
  if (!Number.isSafeInteger(varianceMinor)) {
    throw new RangeError('Shift variance is outside the supported range.');
  }
  return varianceMinor;
}

function validShiftId(id: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(id);
}

export const routes: ApiRoute[] = [
  {
    method: 'GET',
    pattern: '/api/shifts',
    handler: async ({ request }) => {
      const actor = await requireUser(request);
      const role = actor.role;
      const area = new URL(request.url).searchParams.get('area') || '';
      if (area && !allowedArea(role, area)) {
        return json({ error: 'permission_denied' }, 403);
      }
      const chosen = area || roleArea(role);
      const shifts = await rows(
        `SELECT * FROM shifts ${chosen ? 'WHERE area=?' : ''} ORDER BY opened_at DESC LIMIT 100`,
        chosen ? [chosen] : [],
      );
      return json({ shifts: shifts.map(shiftPayload) });
    },
  },
  {
    method: 'POST',
    pattern: '/api/shifts/open',
    handler: async ({ request }) => {
      const actor = await requireUser(request);
      const body = await readJson<Record<string, any>>(request);
      const area = body?.area;
      const opening = body?.openingFloatMinor ?? 0;
      if (!allowedArea(actor.role, area) || !Number.isSafeInteger(opening) || opening < 0) {
        return json({ error: 'invalid_shift_open' }, 400);
      }
      const key = requiredIdempotencyKey(request);
      const result = await withTransaction(async (tx) => {
        await lockAppState(tx);
        const duplicate = await findIdempotent<any>(tx, key, actor.id, 'shift.open');
        if (duplicate) return { response: duplicate, created: false };

        const open = await tx.first<{ id: string }>(
          "SELECT id FROM shifts WHERE area=? AND status='open' LIMIT 1 FOR UPDATE",
          [area],
        );
        if (open) {
          throw new HttpError(409, 'shift_already_open', 'This area already has an open shift.');
        }

        const config = await tx.first<{ currency: string }>('SELECT currency FROM pricing_config WHERE id=1');
        let currency = String(config?.currency || 'EGP');
        if (area === 'cafe') {
          const menuCurrencies = await tx.rows<{ currency: string }>(
            'SELECT DISTINCT currency FROM menu_items WHERE active=TRUE',
          );
          if (menuCurrencies.length > 1) {
            throw new HttpError(
              409,
              'menu_currency_mismatch',
              'Active Café menu items use multiple currencies. Resolve the menu currency before opening a shift.',
            );
          }
          if (menuCurrencies[0]) currency = String(menuCurrencies[0].currency);
        }

        const id = randomUUID();
        const now = new Date();
        await tx.execute(
          "INSERT INTO shifts (id,area,status,opened_by,opening_float_minor,currency,expected_minor) VALUES (?, ?, 'open', ?, ?, ?, ?)",
          [id, area, actor.id, opening, currency, opening],
        );
        const response = {
          shift: {
            id,
            area,
            status: 'open',
            openedBy: actor.id,
            currency,
            openingFloatMinor: opening,
            expectedMinor: opening,
            actualMinor: null,
            varianceMinor: null,
            openedAt: now,
            closedAt: null,
          },
        };
        await writeEvent(
          tx,
          actor.id,
          'shift',
          id,
          'opened',
          { id, area, currency, openingFloatMinor: opening },
          shiftAudience(area),
        );
        await writeAudit(tx, actor.id, 'shift.opened', 'shift', id, null, {
          area,
          currency,
          openingFloatMinor: opening,
        });
        await saveIdempotent(tx, key, actor.id, 'shift.open', response);
        return { response, created: true };
      });
      return json(result.response, result.created ? 201 : 200);
    },
  },
  {
    method: 'POST',
    pattern: '/api/shifts/:id/close',
    handler: async ({ request, params }) => {
      const shiftId = params.id || '';
      const body = await readJson<Record<string, any>>(request);
      const actual = body?.actualMinor;
      const actualInstapay = body?.actualInstapayMinor;
      if (
        !validShiftId(shiftId) ||
        !Number.isSafeInteger(actual) ||
        actual < 0 ||
        (actualInstapay != null && (!Number.isSafeInteger(actualInstapay) || actualInstapay < 0))
      ) {
        return json({ error: 'invalid_shift_close' }, 400);
      }

      const key = requiredIdempotencyKey(request);
      const actor = await requireUser(request);
      const result = await withTransaction(async (tx) => {
        await lockAppState(tx);
        const duplicate = await findIdempotent<any>(tx, key, actor.id, 'shift.close');
        if (duplicate) return { response: duplicate, updated: false };

        const shift = await tx.first<Record<string, any>>(
          'SELECT * FROM shifts WHERE id=? FOR UPDATE',
          [shiftId],
        );
        if (!shift || shift.status !== 'open') {
          throw new HttpError(409, 'shift_not_open', 'Shift is not open.');
        }
        if (!allowedArea(actor.role, shift.area)) {
          throw new HttpError(403, 'permission_denied', 'This role cannot close the selected area shift.');
        }

        const payments = await tx.first<Record<string, any>>(
          "SELECT COALESCE(SUM(CASE WHEN method='cash' THEN CASE WHEN kind='payment' THEN amount_minor ELSE -amount_minor END ELSE 0 END),0) AS cash_total, COALESCE(SUM(CASE WHEN method='instapay' THEN CASE WHEN kind='payment' THEN amount_minor ELSE -amount_minor END ELSE 0 END),0) AS instapay_total FROM payments WHERE shift_id=?",
          [shiftId],
        );
        const movements = await tx.first<Record<string, any>>(
          "SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount_minor ELSE -amount_minor END),0) AS total FROM cash_movements WHERE shift_id=?",
          [shiftId],
        );

        let totals: { expectedCashMinor: number; expectedInstapayMinor: number };
        try {
          totals = calculateShiftTotals({
            openingFloatMinor: Number(shift.opening_float_minor),
            cashNetMinor: Number(payments?.cash_total || 0),
            cashMovementNetMinor: Number(movements?.total || 0),
            instapayNetMinor: Number(payments?.instapay_total || 0),
          });
        } catch {
          throw new HttpError(409, 'cash_total_overflow', 'Shift payment total is outside the supported range.');
        }

        const expected = totals.expectedCashMinor;
        const expectedInstapay = totals.expectedInstapayMinor;
        const variance = shiftVarianceMinor(expected, actual);
        const instapayVariance =
          actualInstapay == null ? null : shiftVarianceMinor(expectedInstapay, actualInstapay);

        await tx.execute(
          "UPDATE shifts SET status='closed',closed_by=?,expected_minor=?,actual_minor=?,variance_minor=?,expected_instapay_minor=?,actual_instapay_minor=?,instapay_variance_minor=?,closed_at=now() WHERE id=?",
          [
            actor.id,
            expected,
            actual,
            variance,
            expectedInstapay,
            actualInstapay ?? null,
            instapayVariance,
            shiftId,
          ],
        );
        await writeEvent(
          tx,
          actor.id,
          'shift',
          shiftId,
          'closed',
          {
            id: shiftId,
            area: shift.area,
            expectedMinor: expected,
            actualMinor: actual,
            varianceMinor: variance,
            expectedInstapayMinor: expectedInstapay,
            actualInstapayMinor: actualInstapay ?? null,
            instapayVarianceMinor: instapayVariance,
          },
          shiftAudience(shift.area),
        );
        await writeAudit(
          tx,
          actor.id,
          'shift.closed',
          'shift',
          shiftId,
          { status: 'open' },
          {
            status: 'closed',
            expectedMinor: expected,
            actualMinor: actual,
            varianceMinor: variance,
            expectedInstapayMinor: expectedInstapay,
            actualInstapayMinor: actualInstapay ?? null,
            instapayVarianceMinor: instapayVariance,
          },
        );

        const response = {
          shift: shiftPayload({
            ...shift,
            status: 'closed',
            closed_by: actor.id,
            expected_minor: expected,
            actual_minor: actual,
            variance_minor: variance,
            expected_instapay_minor: expectedInstapay,
            actual_instapay_minor: actualInstapay ?? null,
            instapay_variance_minor: instapayVariance,
            closed_at: new Date(),
          }),
        };
        await saveIdempotent(tx, key, actor.id, 'shift.close', response);
        return { response, updated: true };
      });
      return json(result.response);
    },
  },
  {
    method: 'POST',
    pattern: '/api/shifts/:id/cash-movements',
    handler: async ({ request, params }) => {
      const shiftId = params.id || '';
      const body = await readJson<Record<string, any>>(request);
      const direction = body?.direction;
      const amount = body?.amountMinor;
      const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
      if (
        !validShiftId(shiftId) ||
        !['in', 'out'].includes(direction) ||
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        reason.length < 2 ||
        reason.length > 500
      ) {
        return json({ error: 'invalid_cash_movement' }, 400);
      }

      const key = requiredIdempotencyKey(request);
      const actor = await requireUser(request);
      const result = await withTransaction(async (tx) => {
        await lockAppState(tx);
        const duplicate = await findIdempotent<any>(tx, key, actor.id, 'shift.cash_movement');
        if (duplicate) return { response: duplicate, created: false };

        const shift = await tx.first<Record<string, any>>(
          'SELECT * FROM shifts WHERE id=? FOR UPDATE',
          [shiftId],
        );
        if (!shift || shift.status !== 'open') {
          throw new HttpError(409, 'shift_not_open', 'Cash movement requires an open shift.');
        }
        if (!allowedArea(actor.role, shift.area)) {
          throw new HttpError(403, 'permission_denied', 'This role cannot update the selected area shift.');
        }

        if (direction === 'out') {
          const cashPayments = await tx.first<Record<string, any>>(
            "SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_minor ELSE -amount_minor END),0) AS total FROM payments WHERE shift_id=? AND method='cash'",
            [shiftId],
          );
          const cashMovements = await tx.first<Record<string, any>>(
            "SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount_minor ELSE -amount_minor END),0) AS total FROM cash_movements WHERE shift_id=?",
            [shiftId],
          );
          const cashOnHand =
            Number(shift.opening_float_minor) +
            Number(cashPayments?.total || 0) +
            Number(cashMovements?.total || 0);
          if (!Number.isSafeInteger(cashOnHand) || amount > cashOnHand) {
            throw new HttpError(
              409,
              'cash_out_exceeds_total',
              'Cash paid out cannot exceed the current shift cash total.',
            );
          }
        }

        const id = randomUUID();
        await tx.execute(
          'INSERT INTO cash_movements (id,shift_id,direction,amount_minor,currency,reason,idempotency_key,created_by) VALUES (?,?,?,?,?,?,?,?)',
          [id, shiftId, direction, amount, shift.currency, reason, key, actor.id],
        );
        const response = {
          movement: {
            id,
            shiftId,
            direction,
            amountMinor: amount,
            currency: shift.currency,
            reason,
            createdBy: actor.id,
            createdAt: new Date().toISOString(),
          },
        };
        await writeEvent(
          tx,
          actor.id,
          'shift',
          shiftId,
          'cash_movement',
          { id, direction, amountMinor: amount, reason },
          shiftAudience(shift.area),
        );
        await writeAudit(tx, actor.id, 'cash_movement.created', 'cash_movement', id, null, {
          shiftId,
          direction,
          amountMinor: amount,
          reason,
        });
        await saveIdempotent(tx, key, actor.id, 'shift.cash_movement', response);
        return { response, created: true };
      });
      return json(result.response, result.created ? 201 : 200);
    },
  },
  {
    method: 'GET',
    pattern: '/api/shifts/:id/cash-movements',
    handler: async ({ request, params }) => {
      const shiftId = params.id || '';
      if (!validShiftId(shiftId)) return json({ error: 'invalid_shift_id' }, 400);

      const shift = await first<{ area: string }>('SELECT area FROM shifts WHERE id=? LIMIT 1', [shiftId]);
      if (!shift) return json({ error: 'shift_not_found' }, 404);

      const actor = await requireUser(request);
      if (!allowedArea(actor.role, shift.area)) return json({ error: 'permission_denied' }, 403);

      const movements = await rows<Record<string, any>>(
        'SELECT m.id,m.direction,m.amount_minor,m.currency,m.reason,m.created_by,u.display_name AS actor_name,m.created_at FROM cash_movements m JOIN app_users u ON u.id=m.created_by WHERE m.shift_id=? ORDER BY m.created_at DESC LIMIT 500',
        [shiftId],
      );
      return json({
        movements: movements.map((row) => ({
          id: row.id,
          direction: row.direction,
          amountMinor: Number(row.amount_minor),
          currency: row.currency,
          reason: row.reason,
          createdBy: row.created_by,
          actorName: row.actor_name,
          createdAt: row.created_at,
        })),
      });
    },
  },
  {
    method: 'GET',
    pattern: '/api/shifts/:id/summary',
    handler: async ({ request, params }) => {
      const shiftId = params.id || '';
      if (!validShiftId(shiftId)) return json({ error: 'invalid_shift_id' }, 400);

      const shift = await first<Record<string, any>>(
        'SELECT id,area,status,currency,opening_float_minor,expected_minor,actual_minor,expected_instapay_minor,actual_instapay_minor,instapay_variance_minor FROM shifts WHERE id=? LIMIT 1',
        [shiftId],
      );
      if (!shift) return json({ error: 'shift_not_found' }, 404);

      const actor = await requireUser(request);
      if (!allowedArea(actor.role, shift.area)) return json({ error: 'permission_denied' }, 403);

      const paymentRows = await first<Record<string, any>>(
        "SELECT COALESCE(SUM(CASE WHEN method='cash' AND kind='payment' THEN amount_minor ELSE 0 END),0) AS paid, COALESCE(SUM(CASE WHEN method='cash' AND kind='refund' THEN amount_minor ELSE 0 END),0) AS refunded, COALESCE(SUM(CASE WHEN method='cash' THEN CASE WHEN kind='payment' THEN amount_minor ELSE -amount_minor END ELSE 0 END),0) AS net, COALESCE(SUM(CASE WHEN method='instapay' AND kind='payment' THEN amount_minor ELSE 0 END),0) AS instapay_paid, COALESCE(SUM(CASE WHEN method='instapay' AND kind='refund' THEN amount_minor ELSE 0 END),0) AS instapay_refunded, COALESCE(SUM(CASE WHEN method='instapay' THEN CASE WHEN kind='payment' THEN amount_minor ELSE -amount_minor END ELSE 0 END),0) AS instapay_net, COALESCE(SUM(CASE WHEN method='card' AND kind='payment' THEN amount_minor ELSE 0 END),0) AS card_paid, COALESCE(SUM(CASE WHEN method='card' AND kind='refund' THEN amount_minor ELSE 0 END),0) AS card_refunded, COALESCE(SUM(CASE WHEN method='other' AND kind='payment' THEN amount_minor ELSE 0 END),0) AS other_paid, COALESCE(SUM(CASE WHEN method='other' AND kind='refund' THEN amount_minor ELSE 0 END),0) AS other_refunded FROM payments WHERE shift_id=?",
        [shiftId],
      );
      const movementRows = await first<Record<string, any>>(
        "SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount_minor ELSE 0 END),0) AS cash_in, COALESCE(SUM(CASE WHEN direction='out' THEN amount_minor ELSE 0 END),0) AS cash_out, COALESCE(SUM(CASE WHEN direction='in' THEN amount_minor ELSE -amount_minor END),0) AS net FROM cash_movements WHERE shift_id=?",
        [shiftId],
      );

      const opening = Number(shift.opening_float_minor);
      let computed: { expectedCashMinor: number; expectedInstapayMinor: number } | null = null;
      if (shift.status === 'open') {
        try {
          computed = calculateShiftTotals({
            openingFloatMinor: opening,
            cashNetMinor: Number(paymentRows?.net),
            cashMovementNetMinor: Number(movementRows?.net),
            instapayNetMinor: Number(paymentRows?.instapay_net),
          });
        } catch {
          return json({ error: 'cash_total_overflow' }, 409);
        }
      }

      const expected = computed?.expectedCashMinor ?? Number(shift.expected_minor);
      const expectedInstapay = computed?.expectedInstapayMinor ?? Number(shift.expected_instapay_minor || 0);
      if (
        ![
          opening,
          expected,
          expectedInstapay,
          Number(paymentRows?.paid),
          Number(paymentRows?.refunded),
          Number(paymentRows?.instapay_paid),
          Number(paymentRows?.instapay_refunded),
          Number(paymentRows?.card_paid),
          Number(paymentRows?.card_refunded),
          Number(paymentRows?.other_paid),
          Number(paymentRows?.other_refunded),
          Number(movementRows?.cash_in),
          Number(movementRows?.cash_out),
        ].every(Number.isSafeInteger) ||
        expected < 0 ||
        expectedInstapay < 0
      ) {
        return json({ error: 'cash_total_overflow' }, 409);
      }

      return json({
        summary: {
          shiftId,
          area: shift.area,
          status: shift.status,
          currency: shift.currency,
          openingFloatMinor: opening,
          expectedMinor: expected,
          actualMinor: shift.actual_minor === null ? null : Number(shift.actual_minor),
          expectedInstapayMinor: expectedInstapay,
          actualInstapayMinor:
            shift.actual_instapay_minor == null ? null : Number(shift.actual_instapay_minor),
          instapayVarianceMinor:
            shift.instapay_variance_minor == null ? null : Number(shift.instapay_variance_minor),
          cashPaymentsMinor: Number(paymentRows?.paid),
          cashRefundsMinor: Number(paymentRows?.refunded),
          instapayPaymentsMinor: Number(paymentRows?.instapay_paid),
          instapayRefundsMinor: Number(paymentRows?.instapay_refunded),
          cardPaymentsMinor: Number(paymentRows?.card_paid),
          cardRefundsMinor: Number(paymentRows?.card_refunded),
          otherPaymentsMinor: Number(paymentRows?.other_paid),
          otherRefundsMinor: Number(paymentRows?.other_refunded),
          cashInMinor: Number(movementRows?.cash_in),
          cashOutMinor: Number(movementRows?.cash_out),
        },
      });
    },
  },
];
