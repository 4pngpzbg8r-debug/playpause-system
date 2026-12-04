import { describe, expect, it } from "vitest";
import { buildFinancialCsv } from "../server/domain/financialCsv";
import { parseFinancialExportFilters } from "../server/domain/financialExportFilters";

describe("financial export", () => {
  it("quotes CSV values and neutralizes spreadsheet formulas", () => {
    const csv = buildFinancialCsv([
      {
        id: "payment-1",
        createdAt: "2026-03-01T10:00:00.000Z",
        businessDate: "2026-03-01",
        area: "cafe",
        businessType: "cafe_order",
        businessId: "order-1",
        invoiceNumber: null,
        shiftId: null,
        kind: "payment",
        method: "card",
        amountMinor: 1250,
        currency: "EGP",
        createdBy: "staff-1",
        actorName: '=HYPERLINK("https://invalid.example","staff")',
      },
    ]);

    expect(csv).toContain('"amountMinor","currency"');
    expect(csv).toContain('"1250","EGP"');
    expect(csv).toContain(`"'=HYPERLINK(""https://invalid.example"",""staff"")"`);
    expect(csv.startsWith("\ufeff")).toBe(true);
    expect(csv).toContain("\r\n");
  });

  it("defaults the date range and validates filters and range caps", () => {
    const valid = parseFinancialExportFilters(
      new URLSearchParams("area=cafe&businessType=cafe_order&kind=refund&method=card"),
      "2026-03-01",
    );
    expect(valid).toEqual({
      ok: true,
      filters: {
        from: "2026-03-01",
        to: "2026-03-01",
        area: "cafe",
        businessType: "cafe_order",
        kind: "refund",
        method: "card",
        shiftId: "",
      },
    });

    expect(
      parseFinancialExportFilters(new URLSearchParams("area=unknown"), "2026-03-01"),
    ).toMatchObject({
      ok: false,
      error: "invalid_area",
    });
    expect(
      parseFinancialExportFilters(
        new URLSearchParams("from=2025-01-01&to=2026-03-01"),
        "2026-03-01",
      ),
    ).toMatchObject({ ok: false, error: "date_range_too_large" });
    expect(
      parseFinancialExportFilters(new URLSearchParams("from=2026-02-31"), "2026-03-01"),
    ).toMatchObject({ ok: false, error: "invalid_date_range" });
  });
});
