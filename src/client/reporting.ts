export interface PaymentRow {
  kind: string;
  currency: string;
  totalMinor: number | string;
}

export interface CurrencyTotal {
  currency: string;
  totalMinor: number;
}

export function aggregatePaymentsByCurrency(rows: readonly PaymentRow[], kind: string): CurrencyTotal[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (row.kind !== kind) continue;
    const currency = String(row.currency || '').toUpperCase();
    const amount = Number(row.totalMinor);
    if (!/^[A-Z]{3}$/.test(currency) || !Number.isFinite(amount)) continue;
    totals.set(currency, (totals.get(currency) || 0) + amount);
  }
  return [...totals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, totalMinor]) => ({ currency, totalMinor }));
}

export function businessTypeTranslationKey(value: unknown): string {
  switch (value) {
    case 'kids_ticket':
    case 'kids':
      return 'kids';
    case 'cafe_order':
    case 'cafe':
      return 'cafe';
    case 'membership':
      return 'membership';
    default:
      return 'payments';
  }
}
