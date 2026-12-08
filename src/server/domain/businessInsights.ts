export interface BusinessPayment {
  business_type: string;
  kind: string;
  currency: string;
  totalMinor: number;
  count: number;
}

export interface BusinessInsight {
  key: string;
  kind: 'observation' | 'recommendation';
  values: Record<string, string | number>;
}

export function buildBusinessInsights(
  payments: readonly BusinessPayment[],
  inventory: { lowStock: number; outOfStock: number },
): BusinessInsight[] {
  const insights: BusinessInsight[] = [];
  const byDivision = new Map<string, Map<string, number>>();
  const byCurrency = new Map<string, number>();

  for (const payment of payments) {
    const sign = payment.kind === 'refund' ? -1 : payment.kind === 'payment' ? 1 : 0;
    if (sign === 0) continue;
    const net = payment.totalMinor * sign;
    byCurrency.set(payment.currency, (byCurrency.get(payment.currency) ?? 0) + net);
    const currencies = byDivision.get(payment.business_type) ?? new Map<string, number>();
    currencies.set(payment.currency, (currencies.get(payment.currency) ?? 0) + net);
    byDivision.set(payment.business_type, currencies);
  }

  for (const [currency, totalMinor] of byCurrency) {
    const kids = byDivision.get('kids_ticket')?.get(currency) ?? 0;
    const cafe = byDivision.get('cafe_order')?.get(currency) ?? 0;
    if (kids + cafe > 0) {
      insights.push({
        key: 'divisionRevenue',
        kind: 'observation',
        values: { currency, kidsMinor: kids, cafeMinor: cafe, totalMinor },
      });
    }
  }

  if (inventory.outOfStock > 0) {
    insights.push({
      key: 'outOfStock',
      kind: 'recommendation',
      values: { count: inventory.outOfStock },
    });
  } else if (inventory.lowStock > 0) {
    insights.push({
      key: 'lowStock',
      kind: 'recommendation',
      values: { count: inventory.lowStock },
    });
  }

  if (!insights.length) {
    insights.push({ key: 'noRecordedSignals', kind: 'observation', values: {} });
  }
  return insights;
}
