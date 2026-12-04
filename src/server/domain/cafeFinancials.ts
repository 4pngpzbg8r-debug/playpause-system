export interface CafeChargeInput {
  subtotalMinor: number;
  discountMinor: number;
  serviceChargeRateBps: number;
  vatRateBps: number;
}

export function calculateCafeCharges(input: CafeChargeInput) {
  const { subtotalMinor, discountMinor, serviceChargeRateBps, vatRateBps } = input;
  if (
    !Number.isSafeInteger(subtotalMinor) ||
    subtotalMinor < 0 ||
    !Number.isSafeInteger(discountMinor) ||
    discountMinor < 0 ||
    discountMinor > subtotalMinor ||
    ![serviceChargeRateBps, vatRateBps].every(
      (rate) => Number.isInteger(rate) && rate >= 0 && rate <= 10_000,
    )
  ) {
    throw new RangeError("Invalid café subtotal, discount, or charge rate.");
  }

  const taxableBaseMinor = subtotalMinor - discountMinor;
  const percentOf = (rateBps: number) =>
    Number((BigInt(taxableBaseMinor) * BigInt(rateBps) + 5_000n) / 10_000n);
  const serviceChargeMinor = percentOf(serviceChargeRateBps);
  const vatMinor = percentOf(vatRateBps);
  const totalMinor = taxableBaseMinor + serviceChargeMinor + vatMinor;
  if (!Number.isSafeInteger(totalMinor))
    throw new RangeError("Café order total exceeds the supported money range.");

  return {
    taxableBaseMinor,
    serviceChargeRateBps,
    serviceChargeMinor,
    vatRateBps,
    vatMinor,
    totalMinor,
  };
}
