import { describe, expect, it } from 'vitest';
import { extractMenuDocument, normalizedMenuName, parseMenuText } from '../server/domain/menuParser.server';

function textPdf(text: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(new TextEncoder().encode(pdf).length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const crossReferenceOffset = new TextEncoder().encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${offset.toString().padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${crossReferenceOffset}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

describe('menu parser', () => {
  it('extracts bilingual category and price candidates conservatively', () => {
    const source = [
      'HOT DRINKS',
      'Espresso 45 EGP',
      'Latte 60 EGP',
      'مشروبات باردة',
      'Iced Tea 55 EGP',
    ].join('\n');

    const candidates = parseMenuText(source, 'EGP');

    expect(candidates.map((item) => item.name)).toEqual(['Espresso', 'Latte', 'Iced Tea']);
    expect(candidates.map((item) => item.priceMinor)).toEqual([4500, 6000, 5500]);
    expect(normalizedMenuName('  ESPRESSO  ')).toBe('espresso');
  });

  it('accepts pre-extracted text without interpreting bytes as PDF', async () => {
    const result = await extractMenuDocument(new TextEncoder().encode('Coffee 50 EGP'), true);

    expect(result.text).toContain('Coffee 50 EGP');
    expect(result.textExtractor).toBe('utf8-text');
    expect(result.pageCount).toBe(1);
  });

  it('extracts PDF text with a DOMMatrix shim when the runtime has no browser geometry APIs', async () => {
    const result = await extractMenuDocument(textPdf('Coffee 50 EGP'), false);

    expect(result.text).toContain('Coffee 50 EGP');
    expect(result.textExtractor).toBe('pdf-parse');
    expect(result.pageCount).toBe(1);
  });
});
