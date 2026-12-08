import { describe, expect, it } from 'vitest';

import { createXlsx } from '../client/exportWorkbook.js';

describe('report workbook export', () => {
  it('creates an XLSX ZIP containing the requested worksheet data', async () => {
    const workbook = createXlsx([['Division', 'Total'], ['Café', 1250]]);
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) resolve(reader.result);
        else reject(new Error('Workbook could not be read as an ArrayBuffer.'));
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(workbook);
    });
    const bytes = new Uint8Array(buffer);
    const content = new TextDecoder().decode(bytes);

    expect(workbook.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(content).toContain('[Content_Types].xml');
    expect(content).toContain('xl/worksheets/sheet1.xml');
    expect(content).toContain('Café');
    expect(content).toContain('<v>1250</v>');
  });
});
