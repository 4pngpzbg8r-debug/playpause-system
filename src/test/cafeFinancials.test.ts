import { describe, expect, it } from "vitest";
import { cafeReceiptMarkup } from "../client/receiptTemplates";
import { calculateCafeCharges } from "../server/domain/cafeFinancials";

describe("café charge calculation", () => {
  it("calculates enabled fees independently on the discounted subtotal", () => {
    expect(
      calculateCafeCharges({
        subtotalMinor: 10_001,
        discountMinor: 1_001,
        serviceChargeRateBps: 1_000,
        vatRateBps: 500,
      }),
    ).toEqual({
      taxableBaseMinor: 9_000,
      serviceChargeRateBps: 1_000,
      serviceChargeMinor: 900,
      vatRateBps: 500,
      vatMinor: 450,
      totalMinor: 10_350,
    });
  });

  it("rounds each fee to the nearest minor unit and permits disabled fees", () => {
    expect(
      calculateCafeCharges({
        subtotalMinor: 1,
        discountMinor: 0,
        serviceChargeRateBps: 5_000,
        vatRateBps: 0,
      }),
    ).toMatchObject({ serviceChargeMinor: 1, vatMinor: 0, totalMinor: 2 });
  });

  it("recalculates from the order subtotal when items are added instead of charging the old total twice", () => {
    const original = calculateCafeCharges({
      subtotalMinor: 1_000,
      discountMinor: 0,
      serviceChargeRateBps: 1_000,
      vatRateBps: 500,
    });
    const updated = calculateCafeCharges({
      subtotalMinor: 1_500,
      discountMinor: 0,
      serviceChargeRateBps: original.serviceChargeRateBps,
      vatRateBps: original.vatRateBps,
    });

    expect(original.totalMinor).toBe(1_150);
    expect(updated).toMatchObject({
      serviceChargeMinor: 150,
      vatMinor: 75,
      totalMinor: 1_725,
    });
  });

  it("renders saved charge snapshots and remains compatible with legacy receipt fields", () => {
    const markup = (snapshot: Record<string, unknown>) =>
      cafeReceiptMarkup(
        {
          currency: "EGP",
          subtotalMinor: 1_000,
          totalMinor: 1_150,
          paidMinor: 1_150,
          dueMinor: 0,
          items: [],
          ...snapshot,
        },
        "en",
      );

    expect(markup({ serviceChargeMinor: 100, vatMinor: 50 })).toContain("Service charge:");
    expect(markup({ serviceMinor: 100, taxMinor: 50 })).toContain("VAT:");
  });

  it("rejects invalid money values and rates", () => {
    expect(() =>
      calculateCafeCharges({
        subtotalMinor: Number.MAX_SAFE_INTEGER,
        discountMinor: 0,
        serviceChargeRateBps: 10_000,
        vatRateBps: 10_000,
      }),
    ).toThrow(RangeError);
    expect(() =>
      calculateCafeCharges({
        subtotalMinor: 100,
        discountMinor: 101,
        serviceChargeRateBps: 0,
        vatRateBps: 0,
      }),
    ).toThrow(RangeError);
  });
});
