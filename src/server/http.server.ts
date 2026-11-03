// Authentication, authorization, idempotency, audit and event helpers shared
// by every PLAYPAUSE API route. This is a direct port of the desktop build's
// http.ts middleware stack, adapted to bearer-token sessions issued by the
// platform auth service instead of the old signed session cookie.
import { randomUUID, createHash } from 'node:crypto';
import { rows, first, fromJson, type TxConnection } from './db.server';
import { getSupabaseAdmin } from './supabase.server';

export type Role = 'management' | 'kids_cashier' | 'cafe_cashier';

export interface AppUser {
  id: string;
  email: string | null;
  username: string | null;
  display_name: string;
  role: Role;
  active: boolean;
  is_owner: boolean;
  permissions_json: unknown;
}

export class HttpError extends Error {
  status: number;
  code: string;
  details?: string[];
  constructor(status: number, code: string, message?: string, details?: string[]) {
    super(message || code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body as any, { status });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return Response.json({ error: error.code, ...(error.message ? { message: error.message } : {}), ...(error.details ? { details: error.details } : {}) }, { status: error.status });
  }
  console.error('[playpause-api]', error);
  return Response.json({ error: 'internal_error', message: 'Unexpected server error.' }, { status: 500 });
}

export async function requireUser(request: Request, roles?: Role[]): Promise<AppUser> {
  const header = request.headers.get('Authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || token.length > 4096) throw new HttpError(401, 'authentication_required');
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, 'authentication_required');
  const found = await first<AppUser & { active: boolean | null; is_owner: boolean | null; user_role: string | null }>(
    'SELECT u.id, u.email, u.username, u.display_name, u.active, u.is_owner, u.permissions_json, r.role::text AS user_role'
    + ' FROM app_users u LEFT JOIN user_roles r ON r.user_id = u.id WHERE u.id = ? LIMIT 1',
    [data.user.id],
  );
  if (!found || !found.active) throw new HttpError(403, 'account_not_authorized');
  const authoritativeRole = found.user_role as Role | null;
  if (!authoritativeRole) throw new HttpError(403, 'account_not_authorized');
  if (roles && !roles.includes(authoritativeRole)) throw new HttpError(403, 'permission_denied');
  return {
    id: found.id,
    email: found.email,
    username: found.username,
    display_name: found.display_name,
    role: found.role as Role,
    active: true,
    is_owner: Boolean(found.is_owner),
    permissions_json: found.permissions_json,
  };
}

export function userOf(user: AppUser | undefined | null): AppUser {
  if (!user) throw new HttpError(500, 'missing_user_context');
  return user;
}

export function requiredIdempotencyKey(request: Request): string {
  const key = request.headers.get('Idempotency-Key') || '';
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) throw new HttpError(400, 'idempotency_key_required', 'A unique Idempotency-Key header is required.');
  return key;
}

export async function readJson<T = any>(request: Request): Promise<T> {
  try { return (await request.json()) as T; } catch { throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.'); }
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export async function lockAppState(tx: TxConnection): Promise<{ id: number; setup_complete: boolean; pricing_version: number }> {
  const row = await tx.first<{ id: number; setup_complete: boolean; pricing_version: number }>('SELECT id, setup_complete, pricing_version FROM app_state WHERE id = 1 FOR UPDATE');
  if (!row) throw new Error('PLAYPAUSE database migration is incomplete.');
  return row;
}

export async function findIdempotent<T>(tx: TxConnection, key: string, actorId: string, operation: string): Promise<T | null> {
  const row = await tx.first<{ actor_id: string; operation: string; response_json: unknown }>(
    'SELECT actor_id, operation, response_json FROM idempotency_records WHERE idempotency_key = ? FOR UPDATE', [key]);
  if (!row) return null;
  if (row.actor_id !== actorId || row.operation !== operation) throw new HttpError(409, 'idempotency_key_conflict', 'Idempotency key was already used for a different operation.');
  return fromJson<T>(row.response_json, null as unknown as T);
}

export async function saveIdempotent(tx: TxConnection, key: string, actorId: string, operation: string, response: unknown): Promise<void> {
  await tx.execute('INSERT INTO idempotency_records (idempotency_key, actor_id, operation, response_json) VALUES (?, ?, ?, ?)', [key, actorId, operation, JSON.stringify(response)]);
}

export async function writeAudit(tx: TxConnection, actorId: string, action: string, entity: string, entityId: string, before: unknown = null, after: unknown = null): Promise<void> {
  await tx.execute(
    'INSERT INTO audit_log (id, actor_id, action, entity, entity_id, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [randomUUID(), actorId, action, entity, entityId, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after)],
  );
}

export function eventAudience(entity: string, action: string): Role[] {
  if (entity === 'ticket' || entity === 'membership' || entity === 'customer') return ['management', 'kids_cashier'];
  if (entity === 'order' || entity === 'cafe_table' || entity === 'menu') return ['management', 'cafe_cashier'];
  if (entity === 'inventory') return ['management'];
  if (entity === 'message') return ['management', 'kids_cashier', 'cafe_cashier'];
  if (entity === 'shift') return ['management', 'kids_cashier', 'cafe_cashier'];
  return ['management'];
}

export async function writeEvent(tx: TxConnection, actorId: string, entity: string, entityId: string, action: string, payload: unknown, audience: Role[] = eventAudience(entity, action)): Promise<void> {
  await tx.execute(
    'INSERT INTO event_log (id, entity, entity_id, action, payload_json, audience_json, actor_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [randomUUID(), entity, entityId, action, JSON.stringify(payload ?? {}), JSON.stringify(audience), actorId],
  );
}
