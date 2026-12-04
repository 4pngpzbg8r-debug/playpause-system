const areas = ["kids", "cafe"] as const;
const businessTypes = ["kids_ticket", "cafe_order", "membership"] as const;
const kinds = ["payment", "refund"] as const;
const methods = ["cash", "instapay", "card", "other"] as const;

export interface FinancialExportFilters {
  from: string;
  to: string;
  area: (typeof areas)[number] | "";
  businessType: (typeof businessTypes)[number] | "";
  kind: (typeof kinds)[number] | "";
  method: (typeof methods)[number] | "";
  shiftId: string;
}

export type FinancialExportFiltersResult =
  | { ok: true; filters: FinancialExportFilters }
  | {
      ok: false;
      error:
        | "invalid_date_range"
        | "date_range_too_large"
        | "invalid_area"
        | "invalid_business_type"
        | "invalid_payment_kind"
        | "invalid_payment_method"
        | "invalid_shift_id";
      status: 400;
    };

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function parseFinancialExportFilters(
  searchParams: URLSearchParams,
  today: string,
): FinancialExportFiltersResult {
  const from = searchParams.get("from") || searchParams.get("to") || today;
  const to = searchParams.get("to") || from;
  if (!validDate(from) || !validDate(to) || from > to)
    return { ok: false, error: "invalid_date_range", status: 400 };
  const dayCount =
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000 + 1;
  if (dayCount > 366) return { ok: false, error: "date_range_too_large", status: 400 };

  const area = searchParams.get("area") || "";
  const businessType = searchParams.get("businessType") || "";
  const kind = searchParams.get("kind") || "";
  const method = searchParams.get("method") || "";
  const shiftId = searchParams.get("shiftId") || "";
  if (area && !areas.includes(area as (typeof areas)[number]))
    return { ok: false, error: "invalid_area", status: 400 };
  if (businessType && !businessTypes.includes(businessType as (typeof businessTypes)[number]))
    return { ok: false, error: "invalid_business_type", status: 400 };
  if (kind && !kinds.includes(kind as (typeof kinds)[number]))
    return { ok: false, error: "invalid_payment_kind", status: 400 };
  if (method && !methods.includes(method as (typeof methods)[number]))
    return { ok: false, error: "invalid_payment_method", status: 400 };
  if (shiftId && !/^[0-9a-f-]{36}$/i.test(shiftId))
    return { ok: false, error: "invalid_shift_id", status: 400 };
  return {
    ok: true,
    filters: {
      from,
      to,
      area: area as FinancialExportFilters["area"],
      businessType: businessType as FinancialExportFilters["businessType"],
      kind: kind as FinancialExportFilters["kind"],
      method: method as FinancialExportFilters["method"],
      shiftId,
    },
  };
}
