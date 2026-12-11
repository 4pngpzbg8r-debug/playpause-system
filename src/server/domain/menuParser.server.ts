import { createHash } from 'node:crypto';
import readXlsxFile from 'read-excel-file/universal';
function minorUnitDigits(currency: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; }
  catch { throw new Error('Currency must be a valid ISO 4217 code.'); }
}

function parseMoneyToMinor(value: string | number, currency: string): number {
  const digits = minorUnitDigits(currency);
  const raw = String(value).trim();
  if (!/^\d+(?:\.\d{1,3})?$/.test(raw)) throw new Error('Enter a non-negative amount with valid decimal places.');
  const [whole, fraction = ''] = raw.split('.');
  if (fraction.length > digits) throw new Error(`This currency accepts at most ${digits} fractional digits.`);
  const minor = Number(whole) * (10 ** digits) + Number((fraction + '0'.repeat(digits)).slice(0, digits) || '0');
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error('Amount is outside the supported range.');
  return minor;
}



export type MenuCandidate = {
  id: string; name: string; category: string; description: string | null;
  priceMinor: number | null; currency: string; confidence: number; warnings: string[]; raw: string;
};
const MONEY_TOKEN = /(\d{1,4}(?:[.,]\d{1,2})?(?:\s*\/\s*\d{1,4}(?:[.,]\s*\d{1,2})?)?)\s*(EGP(?![A-Z])|L\.?E\.?(?![A-Z])|ج\.?\s*م\.?(?!\p{L})|جنيه(?:ات)?(?!\p{L})|USD(?![A-Z])|US\$|\$|EUR(?![A-Z])|€|GBP(?![A-Z])|£|SAR(?![A-Z])|AED(?![A-Z])|KWD(?![A-Z]))/giu;
const KNOWN_SECTION = /^(?:hot drinks?|cold drinks?|coffee|espresso|tea|matcha|blenders?|signature(?: drinks?)?|sparkling|bubble soda|desserts?|snacks?|ice cream|sandwich(?:es)?|kids|menu|مشروبات|مشروبات ساخنة|مشروبات باردة|قهوة|حلويات|عصائر|ماتشا|المشروبات)$/iu;

function cleanName(value: string) {
  return value.replace(/[|•·—–]+/g, ' ').replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').replace(/^[\s:;,\.\-]+|[\s:;,\.\-]+$/g, '').trim();
}
function heading(value: string) {
  const text = cleanName(value);
  if (!text || text.length > 48) return false;
  if (KNOWN_SECTION.test(text)) return true;
  const words = text.split(' ');
  return words.length <= 4 && text === text.toLocaleUpperCase('en') && !/\d/.test(text) && /\b(?:MENU|DRINKS|DESSERTS|SNACKS|MATCHA|COFFEE|BURGERS|SANDWICHES)\b/i.test(text);
}
function toMinor(raw: string, currency: string): number | null {
  const normalized = raw.replace(/,/g, '.').replace(/\s/g, '');
  try { return parseMoneyToMinor(normalized, currency); } catch { return null; }
}

export function parseMenuText(text: string, currency = 'EGP'): MenuCandidate[] {
  const candidates: MenuCandidate[] = [];
  let currentCategory = 'Uncategorized';
  for (const original of text.replace(/\r/g, '').split(/\n|\f/)) {
    const line = original.replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim();
    if (!line || line.length > 500) continue;
    const matches = [...line.matchAll(MONEY_TOKEN)];
    if (!matches.length) {
      const possibleHeading = cleanName(line);
      if (heading(possibleHeading)) currentCategory = possibleHeading;
      continue;
    }
    let priorEnd = 0;
    for (const match of matches) {
      const index = match.index ?? 0;
      const amountText = match[1] || '';
      const marker = (match[2] || '').toLocaleUpperCase();
      const rawName = cleanName(line.slice(priorEnd, index));
      priorEnd = index + match[0].length;
      if (!rawName) continue;
      const warnings: string[] = [];
      const markerCurrency = /EGP|L\.?E\.?|ج\.?\s*م\.?|جنيه/iu.test(marker) ? 'EGP' : /USD|US\$|\$/iu.test(marker) ? 'USD' : /EUR|€/iu.test(marker) ? 'EUR' : /GBP|£/iu.test(marker) ? 'GBP' : /SAR/iu.test(marker) ? 'SAR' : /AED/iu.test(marker) ? 'AED' : /KWD/iu.test(marker) ? 'KWD' : null;
      const numericParts = amountText.split('/').map((x) => x.trim());
      let priceMinor: number | null = null;
      if (markerCurrency && markerCurrency !== currency) warnings.push('currency_marker_does_not_match_selected_import_currency');
      if (numericParts.length === 1 && (!markerCurrency || markerCurrency === currency)) priceMinor = toMinor(numericParts[0], currency);
      else warnings.push('multiple_prices_or_sizes_require_manual_review');
      let name = cleanName(rawName);
      let description: string | null = null;
      const dash = name.search(/\s[–—:-]\s/);
      if (dash > 0) { description = name.slice(dash + 3).trim() || null; name = name.slice(0, dash).trim(); }
      if (name.length < 2) warnings.push('short_or_unreadable_item_name');
      if (name.length > 90) warnings.push('long_item_name_needs_review');
      if (matches.length > 1) warnings.push('multiple_items_on_one_layout_line_check_category_and_name');
      if (priceMinor === null && numericParts.length === 1) warnings.push('price_not_reliably_parsed');
      const stable = createHash('sha256').update(`${currentCategory}\0${name}\0${amountText}\0${line}`).digest('hex').slice(0, 32);
      const confidence = Math.max(0.15, Math.min(0.98, 0.94 - warnings.length * 0.17 - (currentCategory === 'Uncategorized' ? 0.15 : 0)));
      candidates.push({ id: stable, name, category: currentCategory, description, priceMinor, currency, confidence, warnings, raw: line.slice(0, 500) });
    }
    const tail = cleanName(line.slice(priorEnd));
    if (heading(tail)) currentCategory = tail;
    else if (tail && candidates.length) candidates[candidates.length - 1].warnings.push('trailing_text_needs_review');
  }
  return candidates;
}

export function normalizedMenuName(value: string) {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export async function extractMenuDocument(bytes: Uint8Array, plainText: boolean, text?: string) {
  let source: string;
  let pageTexts: string[];
  if (plainText) {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    pageTexts = source.split('\f');
  } else {
    if (text?.trim()) {
      source = text;
      pageTexts = source.split('\f');
    } else {
      if (typeof globalThis.DOMMatrix === 'undefined') {
        const { default: DOMMatrixShim } = await import('@thednp/dommatrix');
        Object.defineProperty(globalThis, 'DOMMatrix', { value: DOMMatrixShim, configurable: true, writable: true });
      }

      const { PDFParse } = await import('pdf-parse');
      const parser = new PDFParse({ data: bytes });
      try {
        const result = await parser.getText();
        pageTexts = result.pages.map((page) => page.text);
        source = pageTexts.join('\n\n');
      } finally {
        await parser.destroy();
      }
    }
  }
  const pages = pageTexts.length ? pageTexts : source.split('\f');
  if (pages.length > 40) throw new Error('PDF page count must be between 1 and 40.');
  const unreadablePages = pages.flatMap((page, index) => page.trim().length < 18 ? [index + 1] : []);
  // A raster/scanned PDF has pages but no text layer at all. Distinguishing this
  // from a genuine parse failure lets the UI tell the operator to paste the
  // menu text instead of retrying an import that can never succeed (OCR is not
  // available in the Worker runtime).
  const imageOnly = pages.length > 0 && pages.every((page) => page.trim().length < 18);
  return {
    text: pages.join('\n\n'),
    pageCount: pages.length,
    unreadablePages,
    imageOnly,
    ocrUsed: false,
    ocrAvailable: false,
    textExtractor: plainText ? 'utf8-text' : text?.trim() ? 'pre-extracted-text' : 'pdf-parse',
  };
}

export async function parseMenuWorkbook(bytes: Uint8Array, currency = 'EGP'): Promise<MenuCandidate[]> {
  const sheets = await readXlsxFile(bytes);
  const candidates: MenuCandidate[] = [];
  const normalize = (value: unknown) => String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/[^a-z\u0600-\u06ff]+/g, ' ').trim();
  const headerColumn = (headers: string[], names: string[]) => headers.findIndex((header) => names.some((name) => header.includes(name)));
  for (const sheet of sheets) {
    const rows = sheet.data as unknown[][];
    if (!rows.length) continue;
    const headerIndex = rows.findIndex((row) => {
      const headers = row.map(normalize);
      return headers.some((header) => ['name', 'item', 'product', 'product name', 'اسم', 'منتج'].some((name) => header.includes(name)))
        && headers.some((header) => ['price', 'cost', 'amount', 'سعر', 'قيمة'].some((name) => header.includes(name)));
    });
    if (headerIndex < 0) continue;
    const headers = rows[headerIndex].map(normalize);
    const nameColumn = headerColumn(headers, ['name', 'item', 'product', 'اسم', 'منتج']);
    const priceColumn = headerColumn(headers, ['price', 'cost', 'amount', 'سعر', 'قيمة']);
    const categoryColumn = headerColumn(headers, ['category', 'section', 'group', 'فئة', 'قسم']);
    const descriptionColumn = headerColumn(headers, ['description', 'details', 'notes', 'وصف']);
    if (nameColumn < 0 || priceColumn < 0) continue;
    for (const row of rows.slice(headerIndex + 1)) {
      const name = cleanName(String(row[nameColumn] ?? ''));
      const rawPrice = String(row[priceColumn] ?? '').trim();
      if (!name && !rawPrice) continue;
      const warnings: string[] = [];
      if (!name) warnings.push('missing_item_name');
      if (!rawPrice) warnings.push('missing_price');
      const numeric = rawPrice.replace(/,/g, '.').replace(/[^\d.]/g, '');
      const priceMinor = numeric && /^\d+(?:\.\d{1,3})?$/.test(numeric) ? toMinor(numeric, currency) : null;
      if (priceMinor === null) warnings.push('price_not_reliably_parsed');
      const category = cleanName(String(categoryColumn >= 0 ? row[categoryColumn] ?? '' : '')) || 'Uncategorized';
      if (category === 'Uncategorized') warnings.push('category_not_found_in_workbook');
      const description = descriptionColumn >= 0 ? cleanName(String(row[descriptionColumn] ?? '')) || null : null;
      const stable = createHash('sha256').update(`${sheet.sheet}\0${category}\0${name}\0${rawPrice}`).digest('hex').slice(0, 32);
      const confidence = Math.max(0.15, Math.min(0.98, 0.96 - warnings.length * 0.18 - (category === 'Uncategorized' ? 0.12 : 0)));
      candidates.push({ id: stable, name, category, description, priceMinor, currency, confidence, warnings, raw: row.slice(0, 12).map(String).join(' | ').slice(0, 500) });
    }
  }
  return candidates;
}
