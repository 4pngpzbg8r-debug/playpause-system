export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function idempotencyKey() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

const pendingPrefix = 'playpause.pending-idempotency.v1:';
const memoryPending = new Map<string, string>();
const pendingTtl = 24 * 60 * 60 * 1000;

function readPending(storageKey: string): string | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(storageKey);
    if (raw) {
      const stored = JSON.parse(raw) as { key?: string; at?: number };
      if (stored.key && Number.isFinite(stored.at) && Date.now() - Number(stored.at) < pendingTtl) return stored.key;
      globalThis.sessionStorage?.removeItem(storageKey);
    }
  } catch { /* Private browsing may disable sessionStorage. */ }
  return memoryPending.get(storageKey) || null;
}

function writePending(storageKey: string, key: string) {
  memoryPending.set(storageKey, key);
  try { globalThis.sessionStorage?.setItem(storageKey, JSON.stringify({ key, at: Date.now() })); } catch { /* Idempotency still applies for this request. */ }
}

function clearPending(storageKey: string) {
  memoryPending.delete(storageKey);
  try { globalThis.sessionStorage?.removeItem(storageKey); } catch { /* Nothing to clear in memory-only mode. */ }
}

async function digestHex(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource);
      return Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
    } catch { /* Use the deterministic fallback below. */ }
  }
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

async function operationFingerprint(path: string, method: string, contentType: string, body: BodyInit | null | undefined) {
  let bodySignature = '';
  if (typeof body === 'string') bodySignature = body;
  else if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) bodySignature = body.toString();
  else if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const fields: string[] = [];
    for (const [name, value] of body.entries()) {
      if (typeof value === 'string') fields.push(`${name}:text:${value}`);
      else {
        const bytes = new Uint8Array(await value.arrayBuffer());
        fields.push(`${name}:file:${value.name}:${value.type}:${await digestHex(bytes)}`);
      }
    }
    bodySignature = fields.join('\n');
  } else if (typeof Blob !== 'undefined' && body instanceof Blob) {
    bodySignature = `blob:${body.type}:${await digestHex(new Uint8Array(await body.arrayBuffer()))}`;
  } else if (body instanceof ArrayBuffer) bodySignature = `array:${await digestHex(new Uint8Array(body))}`;
  else if (ArrayBuffer.isView(body)) bodySignature = `view:${await digestHex(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))}`;
  else if (body !== undefined && body !== null) bodySignature = String(body);
  return `${pendingPrefix}${await digestHex(new TextEncoder().encode(`${method}\n${path}\n${contentType}\n${bodySignature}`))}`;
}

function isRepeatableBody(body: BodyInit | null | undefined): boolean {
  return body == null || typeof body === 'string'
    || (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)
    || (typeof FormData !== 'undefined' && body instanceof FormData)
    || (typeof Blob !== 'undefined' && body instanceof Blob)
    || body instanceof ArrayBuffer || ArrayBuffer.isView(body);
}

export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('://')) throw new Error('Only same-origin relative API paths are permitted.');
  const headers = new Headers(options.headers || {});
  if (options.body && !(typeof FormData !== 'undefined' && options.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  // Attach the signed-in session token so the backend can verify the caller.
  try {
    const { getAccessToken } = await import('./authBridge.js');
    const token = await getAccessToken();
    if (token && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
  } catch { /* Requests stay unauthenticated when no session bridge is available. */ }

  const method = (options.method || 'GET').toUpperCase();
  const suppliedKey = headers.get('Idempotency-Key');
  let storageKey: string | null = null;
  if (path.startsWith('/api/public/') && !['GET', 'HEAD', 'OPTIONS'].includes(method) && suppliedKey) {
    storageKey = await operationFingerprint(path, method, headers.get('Content-Type') || '', options.body);
    const prior = readPending(storageKey);
    headers.set('Idempotency-Key', prior || suppliedKey);
    if (!prior) writePending(storageKey, suppliedKey);
  }

  const request: RequestInit = { ...options, headers, credentials: 'same-origin', cache: 'no-store' };
  let response: Response;
  try {
    response = await fetch(path, request);
  } catch (error) {
    if (!storageKey || !isRepeatableBody(options.body) || !(error instanceof TypeError)) throw error;
    // A network failure can arrive after the transaction committed; retry once with the same key.
    response = await fetch(path, request);
  }

  if (response.status === 204) {
    if (storageKey) clearPending(storageKey);
    return undefined as T;
  }
  const type = response.headers.get('Content-Type') || '';
  const result = type.includes('json') ? await response.json().catch(() => ({})) : await response.text();
  if (!response.ok) throw new ApiError(response.status, result?.error || 'request_failed', result?.message || result?.details?.join?.(' ') || `Request failed (${response.status}).`);
  if (storageKey) clearPending(storageKey);
  return result as T;
}

function currencyDigits(currency: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; }
  catch { return 2; }
}

export function moneyMinor(input: string, currency: string) {
  const value = input.trim().replace(/\s/g, '');
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) throw new Error('Enter a non-negative decimal amount.');
  const digits = currencyDigits(currency);
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > digits && /[^0]/.test(fraction.slice(digits))) throw new Error(`This currency permits at most ${digits} decimal places.`);
  const factor = 10 ** digits;
  const amount = Number(whole) * factor + Number((fraction.slice(0, digits) + '0'.repeat(digits)).slice(0, digits) || '0');
  if (!Number.isSafeInteger(amount)) throw new Error('Amount exceeds the supported range.');
  return amount;
}

export function formatMoney(minor: number, currency = 'EGP', locale = 'en') {
  try {
    const digits = currencyDigits(currency);
    return new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits, numberingSystem: 'latn' }).format(Number(minor) / (10 ** digits));
  } catch { return `${currency} ${Number(minor)}`; }
}

export function moneyMajorString(minor: number, currency = 'EGP') {
  if (!Number.isSafeInteger(minor)) throw new Error('Amount exceeds the supported range.');
  const digits = currencyDigits(currency);
  const value = BigInt(minor);
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const factor = 10n ** BigInt(digits);
  const whole = absolute / factor;
  if (!digits) return `${negative ? '-' : ''}${whole}`;
  const fraction = String(absolute % factor).padStart(digits, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

export function safeId() { return globalThis.crypto?.randomUUID?.() || idempotencyKey(); }
