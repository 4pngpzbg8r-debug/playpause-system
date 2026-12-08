import { describe, expect, it } from 'vitest';

import { buildBusinessInsights } from '../server/domain/businessInsights.js';

describe('record-based business insights', () => {
  it('compares recorded Kids and Café payments per currency without combining currencies', () => {
    expect(
      buildBusinessInsights(
        [
          { business_type: 'kids_ticket', kind: 'payment', currency: 'EGP', totalMinor: 1200, count: 2 },
          { business_type: 'cafe_order', kind: 'payment', currency: 'EGP', totalMinor: 800, count: 1 },
          { business_type: 'cafe_order', kind: 'refund', currency: 'EGP', totalMinor: 300, count: 1 },
          { business_type: 'cafe_order', kind: 'payment', currency: 'USD', totalMinor: 500, count: 1 },
        ],
        { lowStock: 0, outOfStock: 0 },
      ),
    ).toEqual([
      {
        key: 'divisionRevenue',
        kind: 'observation',
        values: { currency: 'EGP', kidsMinor: 1200, cafeMinor: 500, totalMinor: 1700 },
      },
      {
        key: 'divisionRevenue',
        kind: 'observation',
        values: { currency: 'USD', kidsMinor: 0, cafeMinor: 500, totalMinor: 500 },
      },
    ]);
  });

  it('prioritizes out-of-stock recommendations over general low-stock warnings', () => {
    expect(
      buildBusinessInsights([], { lowStock: 4, outOfStock: 2 }),
    ).toEqual([{ key: 'outOfStock', kind: 'recommendation', values: { count: 2 } }]);
  });

  it('does not invent an insight when the records contain no signal', () => {
    expect(buildBusinessInsights([], { lowStock: 0, outOfStock: 0 })).toEqual([
      { key: 'noRecordedSignals', kind: 'observation', values: {} },
    ]);
  });
});
