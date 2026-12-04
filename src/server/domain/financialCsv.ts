export interface FinancialCsvRow {
  id: string;
  createdAt: string | Date;
  businessDate: string;
  area: string;
  businessType: string;
  businessId: string;
  invoiceNumber: string | null;
  shiftId: string | null;
  kind: string;
  method: string;
  amountMinor: number;
  currency: string;
  createdBy: string;
  actorName: string;
}

const columns: Array<keyof FinancialCsvRow> = [
  "id",
  "createdAt",
  "businessDate",
  "area",
  "businessType",
  "businessId",
  "invoiceNumber",
  "shiftId",
  "kind",
  "method",
  "amountMinor",
  "currency",
  "createdBy",
  "actorName",
];

export function financialCsvCell(value: unknown): string {
  const raw = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildFinancialCsv(rows: readonly FinancialCsvRow[]): string {
  return (
    "\ufeff" +
    [
      columns.map(financialCsvCell).join(","),
      ...rows.map((row) => columns.map((column) => financialCsvCell(row[column])).join(",")),
    ].join("\r\n")
  );
}
