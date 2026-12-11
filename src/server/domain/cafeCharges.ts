export interface CafeChargeConfig {
  serviceEnabled: boolean;
  servicePercent: number;
  vatEnabled: boolean;
  vatPercent: number;
}

export function calculateCafeCharges(
  subtotalMinor: number,
  discountMinor: number,
  config: CafeChargeConfig,
) {
  if (
    !Number.isSafeInteger(subtotalMinor) ||
    subtotalMinor < 0 ||
    !Number.isSafeInteger(discountMinor) ||
    discountMinor < 0 ||
    discountMinor > subtotalMinor
  ) {
    throw new RangeError(
      "Café subtotal and discount must be valid non-negative minor-unit amounts.",
    );
  }
  for (const percent of [config.servicePercent, config.vatPercent]) {
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw new RangeError("Café charge percentages must be between 0 and 100.");
    }
  }

  const taxableMinor = subtotalMinor - discountMinor;
  const serviceMinor = config.serviceEnabled
    ? Math.round((taxableMinor * config.servicePercent) / 100)
    : 0;
  const vatMinor = config.vatEnabled
    ? Math.round((taxableMinor * config.vatPercent) / 100)
    : 0;
  const totalMinor = taxableMinor + serviceMinor + vatMinor;
  if (!Number.isSafeInteger(totalMinor)) {
    throw new RangeError("Café invoice total exceeds the supported money range.");
  }

  return { taxableMinor, serviceMinor, vatMinor, totalMinor };
}
