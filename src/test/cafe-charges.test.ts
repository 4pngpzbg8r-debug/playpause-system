import { describe, expect, it } from "vitest";

import { calculateCafeCharges } from "../server/domain/cafeCharges.js";

describe("Café service charge and VAT calculations", () => {
  it("keeps both charges off unless management enables them", () => {
    expect(
      calculateCafeCharges(10_000, 0, {
        serviceEnabled: false,
        servicePercent: 12,
        vatEnabled: false,
        vatPercent: 14,
      }),
    ).toEqual({ taxableMinor: 10_000, serviceMinor: 0, vatMinor: 0, totalMinor: 10_000 });
  });

  it("calculates enabled charges on the discounted subtotal and rounds to minor units", () => {
    expect(
      calculateCafeCharges(10_001, 1, {
        serviceEnabled: true,
        servicePercent: 12,
        vatEnabled: true,
        vatPercent: 14,
      }),
    ).toEqual({ taxableMinor: 10_000, serviceMinor: 1_200, vatMinor: 1_400, totalMinor: 12_600 });
  });

  it("supports enabling either charge without enabling the other", () => {
    expect(
      calculateCafeCharges(10_000, 0, {
        serviceEnabled: true,
        servicePercent: 12,
        vatEnabled: false,
        vatPercent: 14,
      }),
    ).toEqual({ taxableMinor: 10_000, serviceMinor: 1_200, vatMinor: 0, totalMinor: 11_200 });
    expect(
      calculateCafeCharges(10_000, 0, {
        serviceEnabled: false,
        servicePercent: 12,
        vatEnabled: true,
        vatPercent: 14,
      }),
    ).toEqual({ taxableMinor: 10_000, serviceMinor: 0, vatMinor: 1_400, totalMinor: 11_400 });
  });

  it("rejects invalid discounts and percentages", () => {
    expect(() =>
      calculateCafeCharges(100, 101, {
        serviceEnabled: false,
        servicePercent: 12,
        vatEnabled: false,
        vatPercent: 14,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateCafeCharges(100, 0, {
        serviceEnabled: true,
        servicePercent: 120,
        vatEnabled: false,
        vatPercent: 14,
      }),
    ).toThrow(RangeError);
  });
});
