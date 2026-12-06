import { beforeEach, describe, expect, it, vi } from 'vitest';

const testDoubles = vi.hoisted(() => {
  const transaction = {
    rows: vi.fn(async (_query: string, _values: unknown[] = []) => [] as Record<string, unknown>[]),
    first: vi.fn(async () => undefined),
    execute: vi.fn(async () => undefined),
  };

  return {
    transaction,
    hostedTransaction: vi.fn(async (work: (connection: typeof transaction) => unknown) => work(transaction)),
    authenticate: vi.fn(async () => ({
      id: 'test-manager', email: null, username: null, display_name: 'Test Manager',
      role: 'management' as const, active: true, is_owner: false, permissions_json: {},
    })),
    lockAppState: vi.fn(async () => { throw new Error('The sweep must not lock app_state.'); }),
  };
});

vi.mock('../server/db.server', () => ({
  rows: vi.fn(async () => []),
  fromJson: vi.fn((_value: unknown, fallback: unknown) => fallback),
  withTransaction: testDoubles.hostedTransaction,
}));

vi.mock('../server/http.server', () => ({
  HttpError: class extends Error {},
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  readJson: vi.fn(async (request: Request) => request.json()),
  requireUser: testDoubles.authenticate,
  requiredIdempotencyKey: vi.fn(() => 'test-key'),
  findIdempotent: vi.fn(async () => null),
  lockAppState: testDoubles.lockAppState,
  saveIdempotent: vi.fn(async () => {}),
  writeAudit: vi.fn(async () => {}),
  writeEvent: vi.fn(async () => {}),
}));

import { routes } from '../server/api/kids.server';

describe('Kids Area overtime sweep', () => {
  beforeEach(() => {
    testDoubles.transaction.rows.mockClear();
    testDoubles.hostedTransaction.mockClear();
    testDoubles.authenticate.mockClear();
    testDoubles.lockAppState.mockClear();
  });

  it('sweeps tickets without requiring access to app_state', async () => {
    const sweepRoute = routes.find((route) => route.method === 'POST' && route.pattern === '/api/kids/overtime/sweep');
    if (!sweepRoute) throw new Error('Overtime sweep route was not registered.');

    const response = await sweepRoute.handler({
      request: new Request('http://localhost/api/kids/overtime/sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
      params: {},
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ processed: 0, eventCount: 0 });
    expect(testDoubles.lockAppState).not.toHaveBeenCalled();
    expect(testDoubles.transaction.rows).toHaveBeenCalledOnce();
    expect(testDoubles.transaction.rows.mock.calls[0]?.[0]).toContain('FROM kids_tickets');
  });
});