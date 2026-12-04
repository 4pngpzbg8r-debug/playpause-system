import { enqueueOfflineOperation, isQueueableMutation } from "./offlineOutbox.js";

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

const pendingPrefix = 'playpause.pending-idempotency.v2:';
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

async function operationFingerprint(actorId: string, path: string, method: string, contentType: string, body: BodyInit | null | undefined) {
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
  return `${pendingPrefix}${await digestHex(new TextEncoder().encode(`${actorId}\n${method}\n${path}\n${contentType}\n${bodySignature}`))}`;
}

function isRepeatableBody(body: BodyInit | null | undefined): boolean {
  return body == null || typeof body === 'string'
    || (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)
    || (typeof FormData !== 'undefined' && body instanceof FormData)
    || (typeof Blob !== 'undefined' && body instanceof Blob)
    || body instanceof ArrayBuffer || ArrayBuffer.isView(body);
}

export interface ApiRequestOptions extends RequestInit {
  expectedActorId?: string;
  skipOfflineQueue?: boolean;
}

export async function api<T = any>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('://')) throw new Error('Only same-origin relative API paths are permitted.');
  const { expectedActorId, skipOfflineQueue, ...requestOptions } = options;
  const headers = new Headers(requestOptions.headers || {});
  if (requestOptions.body && !(typeof FormData !== 'undefined' && requestOptions.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');

  // Attach the signed-in session token so the backend can verify the caller.
  let actorId: string | null = null;
  let identityError: unknown = null;
  try {
    const { getSessionIdentity } = await import('./authBridge.js');
    const identity = await getSessionIdentity();
    actorId = identity.userId;
    if (identity.accessToken && !headers.has('Authorization')) headers.set('Authorization', `Bearer ${identity.accessToken}`);
  } catch (error) {
    identityError = error;
  }
  if (expectedActorId && identityError) throw new ApiError(0, 'offline_actor_unavailable', 'Could not verify the account for queued operation replay.');
  if (expectedActorId && actorId !== expectedActorId) throw new ApiError(0, 'offline_actor_mismatch', 'Queued operation belongs to a different signed-in account.');

  const method = (requestOptions.method || 'GET').toUpperCase();
  const suppliedKey = headers.get('Idempotency-Key');
  let storageKey: string | null = null;
  if (path.startsWith('/api/public/') && !['GET', 'HEAD', 'OPTIONS'].includes(method) && suppliedKey) {
    storageKey = await operationFingerprint(actorId || 'anonymous', path, method, headers.get('Content-Type') || '', requestOptions.body);
    const prior = readPending(storageKey);
    headers.set('Idempotency-Key', prior || suppliedKey);
    if (!prior) writePending(storageKey, suppliedKey);
  }

  const request: RequestInit = { ...requestOptions, headers, credentials: 'same-origin', cache: 'no-store' };
  let response: Response;
  try {
    response = await fetch(path, request);
  } catch (error) {
    if (!storageKey || !isRepeatableBody(requestOptions.body) || !(error instanceof TypeError)) throw error;
    // A network failure can arrive after the transaction committed; retry once with the same key.
    try {
      response = await fetch(path, request);
    } catch (retryError) {
      const idempotencyKey = headers.get('Idempotency-Key');
      const contentType = headers.get('Content-Type') || '';
      if (skipOfflineQueue) throw retryError;
      const queueInput = {
        actorId,
        path,
        method,
        contentType,
        body: requestOptions.body,
        idempotencyKey,
        fingerprint: storageKey,
      };
      if (!isQueueableMutation(queueInput)) {
        if (storageKey) throw new ApiError(0, 'offline_not_queued', 'The server did not confirm this operation. It is not supported for offline queuing and was not saved.');
        throw retryError;
      }
      try {
        await enqueueOfflineOperation(queueInput);
      } catch (queueError) {
        const detail = queueError instanceof Error ? ` ${queueError.message}` : '';
        throw new ApiError(0, 'offline_queue_unavailable', `The server did not confirm the operation, and it could not be stored for offline sync.${detail}`);
      }
      throw new ApiError(0, 'offline_queued', 'Queued on this device for sync. The server has not confirmed this operation yet.');
    }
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
