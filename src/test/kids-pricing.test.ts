import { describe, expect, it } from 'vitest';
import { calculateKidsPrice, type PricingConfig } from '../server/domain/pricing.server';

const config: PricingConfig = {
  currency: 'EGP',
  timezone: 'Africa/Cairo',
  intervalMinutes: 30,
  intervalRates: [
    { interval: 1, priceMinor: 9_000 },
    { interval: 2, priceMinor: 9_000 },
    { interval: 3, priceMinor: 7_200 },
    { interval: 4, priceMinor: 7_200 },
    { interval: 5, priceMinor: 0 },
    { interval: 6, priceMinor: 0 },
  ],
  promotions: [],
  membershipEnabled: false,
  membershipDiscountPercent: 0,
  version: 1,
};

describe('Kids Area configured pricing', () => {
  it('charges EGP 180 for the first hour', () => {
    expect(calculateKidsPrice({ config, durationMinutes: 60 }).totalMinor).toBe(18_000);
  });

  it('charges 20% less for the second hour', () => {
    const firstHour = calculateKidsPrice({ config, durationMinutes: 60 }).totalMinor;
    const twoHours = calculateKidsPrice({ config, durationMinutes: 120 }).totalMinor;
    expect(twoHours - firstHour).toBe(14_400);
  });

  it('keeps the third hour free', () => {
    const twoHours = calculateKidsPrice({ config, durationMinutes: 120 }).totalMinor;
    const threeHours = calculateKidsPrice({ config, durationMinutes: 180 }).totalMinor;
    expect(threeHours).toBe(twoHours);
  });
});