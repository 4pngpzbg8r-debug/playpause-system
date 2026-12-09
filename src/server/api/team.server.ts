import { randomUUID, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { rows as dbRows, withTransaction, fromJson } from '../db.server';
import { requireUser, requiredIdempotencyKey, lockAppState, findIdempotent, saveIdempotent, writeAudit, writeEvent, readJson, type Role, type AppUser } from '../http.server';
import type { ApiRoute } from './router.server';

export const routes: ApiRoute[] = [];
// Keep legacy explicit error bodies rather than adding messages to validation failures.
type LegacyHandler = (req: any, res: any, next: (error: unknown) => never) => unknown;
function register(method: string, pattern: string, management: boolean, handler: LegacyHandler) {
  routes.push({ method, pattern, handler: async ({ request, params }) => {
    const actor = await requireUser(request, management ? ['management'] : undefined);
    let response: Response | undefined; let status = 200;
    const res = { status(code: number) { status = code; return res; }, json(body: unknown) { response = Response.json(body, { status }); return response; }, end() { response = new Response(null, { status }); return response; } };
    const req = { actor, request, params, query: Object.fromEntries(new URL(request.url).searchParams), body: ['POST','PATCH'].includes(method) ? await readJson(request) : undefined };
    await handler(req, res, (error) => { throw error; });
    if (!response) throw new Error('Legacy handler did not return a response.');
    return response;
  } });
}
const router = { get: (p: string, _: unknown, h: LegacyHandler) => register('GET', p, false, h), post: (p: string, _: unknown, h: LegacyHandler) => register('POST', p, false, h) };
const userRequired = null;
const userOf = (req: { actor: AppUser }) => req.actor;
const publishCommittedEvent = (_event: unknown) => {};
const legacyKey = (req: { request: Request }) => requiredIdempotencyKey(req.request);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Channel = 'team' | 'kids' | 'cafe' | 'direct';
const roleChannels = (role: Role): Channel[] => role === 'management' ? ['team', 'kids', 'cafe'] : ['team', role === 'kids_cashier' ? 'kids' : 'cafe'];
const channelAudience = (channel: Exclude<Channel, 'direct'>): Role[] => channel === 'team' ? ['management', 'kids_cashier', 'cafe_cashier'] : channel === 'kids' ? ['management', 'kids_cashier'] : ['management', 'cafe_cashier'];
const permittedRecipientRoles = (role: Role): Role[] => role === 'management' ? ['management', 'kids_cashier', 'cafe_cashier'] : ['management', role];

router.get('/api/messages/recipients', userRequired, async (req, res, next) => {
  try {
    const actor = userOf(req); const roles = permittedRecipientRoles(actor.role as Role); const marks = roles.map(() => '?').join(',');
    const rows = await dbRows(`SELECT id,display_name,role FROM app_users WHERE active=TRUE AND role IN (${marks}) AND id<>? ORDER BY role,display_name`, [...roles, actor.id]);
    return res.json({ recipients: rows.map((row: any) => ({ id: row.id, name: row.display_name, role: row.role })) });
  } catch (error) { next(error); }
});

router.get('/api/messages', userRequired, async (req, res, next) => {
  try {
    const actor = userOf(req); const role = actor.role as Role;
    const requested = typeof req.query.channel === 'string' ? req.query.channel : '';
    const allowed = roleChannels(role);
    if (requested && requested !== 'direct' && !allowed.includes(requested as Channel)) return res.status(403).json({ error: 'permission_denied' });
    if (requested && requested !== 'direct' && !['team', 'kids', 'cafe'].includes(requested)) return res.status(400).json({ error: 'invalid_message_channel' });
    const conditions: string[] = []; const params: string[] = [];
    if (!requested || requested === 'direct') { conditions.push("(m.channel='direct' AND (m.sender_id=? OR m.recipient_id=?))"); params.push(actor.id, actor.id); }
    if (!requested || requested !== 'direct') {
      const channels = requested ? [requested] : allowed; const marks = channels.map(() => '?').join(',');
      conditions.push(`(m.recipient_id IS NULL AND m.channel IN (${marks}))`); params.push(...channels);
    }
    const rows = await dbRows(
      `SELECT m.id,m.channel,m.body,m.audience_json,m.sender_id,m.recipient_id,m.conversation_key,m.created_at,
       sender.display_name AS sender_name,recipient.display_name AS recipient_name,
       own_read.read_at AS own_read_at,recipient_read.read_at AS recipient_read_at
       FROM team_messages m JOIN app_users sender ON sender.id=m.sender_id
       LEFT JOIN app_users recipient ON recipient.id=m.recipient_id
       LEFT JOIN team_message_reads own_read ON own_read.message_id=m.id AND own_read.user_id=?
       LEFT JOIN team_message_reads recipient_read ON recipient_read.message_id=m.id AND recipient_read.user_id=m.recipient_id
       WHERE ${conditions.join(' OR ')} ORDER BY m.created_at DESC,m.id DESC LIMIT 300`, [actor.id, ...params],
    );
    const messages = rows.filter((row: any) => {
      if (row.channel === 'direct') return row.sender_id === actor.id || row.recipient_id === actor.id;
      const audience = fromJson<any[]>(row.audience_json, []); return Array.isArray(audience) && audience.includes(role);
    }).map((row: any) => ({
      id: row.id, channel: row.channel, body: row.body, senderId: row.sender_id, senderName: row.sender_name,
      recipientId: row.recipient_id, recipientName: row.recipient_name, conversationKey: row.conversation_key,
      createdAt: row.created_at, readAt: row.channel === 'direct' && row.sender_id === actor.id ? row.recipient_read_at : row.own_read_at,
      unread: row.sender_id !== actor.id && !row.own_read_at,
    })).reverse();
    return res.json({ messages });
  } catch (error) { next(error); }
});

router.post('/api/messages', userRequired, async (req, res, next) => {
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  const channel = req.body?.channel as Channel;
  const recipientId = typeof req.body?.recipientId === 'string' ? req.body.recipientId : null;
  const actor = userOf(req); const role = actor.role as Role;
  if (body.length < 1 || body.length > 2000) return res.status(400).json({ error: 'invalid_message' });
  if (channel === 'direct') {
    if (!recipientId || !uuid.test(recipientId) || recipientId === actor.id) return res.status(400).json({ error: 'invalid_message_recipient' });
  } else if (!['team', 'kids', 'cafe'].includes(channel) || !roleChannels(role).includes(channel)) return res.status(403).json({ error: 'permission_denied' });
  let key: string;
  try { key = legacyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'message.create');
      if (duplicate) return { response: duplicate, event: null };
      let target: any = null; let audience: Role[] = []; let audienceUsers: string[] = []; let conversationKey = `group:${channel}`;
      if (channel === 'direct') {
        const targets = await connection.rows('SELECT id,display_name,role FROM app_users WHERE id=? AND active=TRUE LIMIT 1', [recipientId]);
        target = targets[0];
        if (!target || !permittedRecipientRoles(role).includes(target.role as Role)) throw Object.assign(new Error('This employee is not an available recipient for your role.'), { status: 403, code: 'message_recipient_forbidden' });
        conversationKey = [actor.id, recipientId!].sort().join(':'); audienceUsers = [...new Set([actor.id, recipientId!])];
      } else audience = channelAudience(channel);
      const id = randomUUID();
      await connection.execute('INSERT INTO team_messages (id,channel,body,audience_json,sender_id,idempotency_key,conversation_key,recipient_id) VALUES (?,?,?,?,?,?,?,?)', [id, channel, body, JSON.stringify(audience), actor.id, key, conversationKey, recipientId]);
      const responseMessage = { id, channel, body, senderId: actor.id, senderName: actor.display_name, recipientId, recipientName: target?.display_name || null, conversationKey, createdAt: new Date().toISOString(), readAt: null, unread: false };
      const event = (await writeEvent(connection, actor.id, 'message', id, 'created', { id, channel, body, senderId: actor.id, senderName: actor.display_name, recipientId, recipientName: target?.display_name || null }, audience), true);
      await writeAudit(connection, actor.id, 'message.created', 'message', id, null, { channel, recipientId });
      const response = { message: responseMessage };
      await saveIdempotent(connection, key, actor.id, 'message.create', response);
      return { response, event: true };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.status(result.event ? 201 : 200).json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'message_post_failed', message: error.message });
    return next(error);
  }
});

router.post('/api/messages/read', userRequired, async (req, res, next) => {
  const rawIds = req.body?.ids;
  if (!Array.isArray(rawIds) || rawIds.length > 100 || rawIds.some((id: unknown) => typeof id !== 'string' || !uuid.test(id))) return res.status(400).json({ error: 'invalid_message_read_list' });
  const actor = userOf(req); const role = actor.role as Role; const ids = [...new Set(rawIds as string[])]; const events: any[] = [];
  try {
    await withTransaction(async (connection) => {
      await lockAppState(connection);
      for (const id of ids) {
        const rows = await connection.rows('SELECT id,channel,body,audience_json,sender_id,recipient_id FROM team_messages WHERE id=? FOR UPDATE', [id]);
        const message: any = rows[0];
        if (!message || message.sender_id === actor.id) continue;
        let permitted = message.recipient_id === actor.id;
        if (message.recipient_id === null && roleChannels(role).includes(message.channel as Channel)) {
          const audience = fromJson<any[]>(message.audience_json, []); permitted = Array.isArray(audience) && audience.includes(role);
        }
        if (!permitted) continue;
        const inserted = await connection.rows('INSERT INTO team_message_reads (message_id,user_id) VALUES (?,?) ON CONFLICT (message_id,user_id) DO NOTHING RETURNING message_id', [id, actor.id]);
        if (inserted.length > 0 && message.channel === 'direct') {
          events.push(await writeEvent(connection, actor.id, 'message', id, 'read', { id, readBy: actor.id }, []));
        }
      }
    });
    events.forEach(publishCommittedEvent);
    return res.json({ read: ids.length });
  } catch (error) { next(error); }
});

const manager = null;
const revokeUserRealtime = (_id: string) => {};
const managementRouter = { get: (p: string, _: unknown, h: LegacyHandler) => register('GET', p, true, h), post: (p: string, _: unknown, h: LegacyHandler) => register('POST', p, true, h), patch: (p: string, _: unknown, h: LegacyHandler) => register('PATCH', p, true, h), delete: (p: string, _: unknown, h: LegacyHandler) => register('DELETE', p, true, h) };
const roleSchema = z.enum(['management', 'kids_cashier', 'cafe_cashier']);
const inviteSchema = z.object({ email: z.string().trim().email().max(254), role: roleSchema }).strict();
export function mayGrantManagementRole(isOwner: boolean, currentRole: Role | null, requestedRole: Role): boolean {
  return isOwner || requestedRole !== 'management' || currentRole === 'management';
}
const localUserSchema = z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/), email: z.string().trim().email().max(254).optional(), password: z.string().min(12).max(128).optional(), displayName: z.string().trim().min(1).max(191), role: roleSchema }).strict();
const localPasswordSchema = z.object({ password: z.string().min(12).max(128).optional(), newPassword: z.string().min(12).max(128).optional() }).strict().refine(x => Boolean(x.password || x.newPassword));
const uuidSchema = z.string().uuid();

managementRouter.get('/api/team/users', manager, async (_req, res, next) => {
  try {
    const users = await dbRows('SELECT id,email,username,display_name,role,active,is_owner,permissions_json,(floor(extract(epoch from updated_at)*1000)::bigint) AS "sessionVersion",TRUE AS "hasLocalPassword",created_at,updated_at FROM app_users ORDER BY active DESC,role,display_name');
    return res.json({ users: users.map(user => ({ ...user, sessionVersion: Number(user.sessionVersion) })) });
  } catch (error) { next(error); }
});

managementRouter.post('/api/team/local-users', manager, async (req, res, next) => {
  const parsed = localUserSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_local_user', details: parsed.error.issues.map((issue) => issue.message) });
  const actor = userOf(req);
  if (!mayGrantManagementRole(actor.is_owner, null, parsed.data.role)) return res.status(403).json({ error: 'owner_required', message: 'Only the PLAYPAUSE owner can create another management account.' });
  let key: string;
  try { key = legacyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  
  const username = parsed.data.username;
  const email = (parsed.data.email || `${username}@users.playpause.app`).toLowerCase();
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'team_local_user.create');
      if (duplicate) return { response: duplicate, event: null, created: false };
      const existing = await connection.rows('SELECT id FROM app_users WHERE lower(email)=? LIMIT 1', [email]);
      if (existing.length) throw Object.assign(new Error('That email is already assigned.'), { status: 409, code: 'email_in_use' });
      const takenName = await connection.rows('SELECT id FROM app_users WHERE lower(username)=? LIMIT 1', [username]);
      if (takenName.length) throw Object.assign(new Error('That username is already taken.'), { status: 409, code: 'username_in_use' });
      const initialPassword = parsed.data.password || randomBytes(9).toString('base64url');
      const { getSupabaseAdmin } = await import('../supabase.server');
      const admin = getSupabaseAdmin();
      const created = await admin.auth.admin.createUser({ email, password: initialPassword, email_confirm: true, user_metadata: { full_name: parsed.data.displayName } });
      if (created.error || !created.data.user) throw Object.assign(new Error(created.error?.message || 'Account creation failed.'), { status: 400, code: 'local_user_create_failed' });
      const id = created.data.user.id;
      // Auth's insert trigger creates the application row outside this transaction.
      await connection.execute('UPDATE app_users SET role=?,active=TRUE,display_name=?,username=?,updated_at=clock_timestamp() WHERE id=?', [parsed.data.role, parsed.data.displayName, username, id]);
      await connection.execute('INSERT INTO user_roles (user_id, role) VALUES (?, ?::pp_role) ON CONFLICT (user_id, role) DO NOTHING', [id, parsed.data.role]);
      await connection.execute('DELETE FROM user_roles WHERE user_id=? AND role::text <> ?', [id, parsed.data.role]);
      const user = { id, email, username, name: parsed.data.displayName, role: parsed.data.role, active: true, isOwner: false, hasLocalPassword: true };
      const event = (await writeEvent(connection, actor.id, 'user', id, 'local_account_created', user, ['management']), true);
      await writeAudit(connection, actor.id, 'user.local_account_created', 'user', id, null, { username, role: parsed.data.role, displayName: parsed.data.displayName });
      const response = { user, ...(!parsed.data.password ? { initialPassword } : {}) };
      await saveIdempotent(connection, key, actor.id, 'team_local_user.create', response);
      return { response, event: true, created: true };
    });
    if (result.event) publishCommittedEvent(result.event);
    return res.status(result.created ? 201 : 200).json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'local_user_create_failed', message: error.message });
    if (error?.code === '23505') return res.status(409).json({ error: 'email_in_use', message: 'That email is already assigned.' });
    return next(error);
  }
});

managementRouter.post('/api/team/users/:id/local-password', manager, async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  const parsed = localPasswordSchema.safeParse(req.body);
  if (!uuidSchema.safeParse(id).success || !parsed.success) return res.status(400).json({ error: 'invalid_local_password_reset' });
  const actor = userOf(req);
  if (!actor.is_owner && id === actor.id) return res.status(403).json({ error: 'self_service_password_change_required', message: 'Change your own password through your authenticated account settings.' });

  
  let key: string;
  try { key = legacyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'team_user.local_password_reset');
      if (duplicate) return { response: duplicate, event: null, userId: id, changed: false };
      const users = await connection.rows('SELECT id,username,role,active,is_owner,(floor(extract(epoch from updated_at)*1000)::bigint) AS session_version FROM app_users WHERE id=? FOR UPDATE', [id]);
      const target = users[0];
      if (!target) throw Object.assign(new Error('The PLAYPAUSE account was not found.'), { status: 404, code: 'user_not_found' });
      if (Boolean(target.is_owner) && !actor.is_owner) throw Object.assign(new Error('Only the owner can reset the owner account.'), { status: 403, code: 'owner_reset_forbidden' });
      const username = target.username;
      const nextVersion = Math.max(Date.now(), Number(target.session_version) + 1);
      const { getSupabaseAdmin } = await import('../supabase.server');
      const reset = await getSupabaseAdmin().auth.admin.updateUserById(id, { password: parsed.data.password || parsed.data.newPassword });
      if (reset.error) throw Object.assign(new Error(reset.error.message), { status: 400, code: 'local_password_reset_failed' });
      await connection.execute('UPDATE app_users SET updated_at=to_timestamp(?::double precision/1000) WHERE id=?', [nextVersion, id]);
      const user = { id, username, role: target.role, active: Boolean(target.active), sessionVersion: nextVersion, hasLocalPassword: true };
      const event = (await writeEvent(connection, actor.id, 'user', id, 'local_password_reset', { id, username, sessionVersion: nextVersion }, ['management']), true);
      await writeAudit(connection, actor.id, 'user.local_password_reset', 'user', id, { username: target.username }, { username, sessionVersion: nextVersion });
      const response = { user };
      await saveIdempotent(connection, key, actor.id, 'team_user.local_password_reset', response);
      return { response, event, userId: id, changed: true };
    });
    if (result.changed) revokeUserRealtime(result.userId);
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) {
    if (error?.status) return res.status(error.status).json({ error: error.code || 'local_password_reset_failed', message: error.message });
    if (error?.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'username_in_use', message: 'That username is already assigned.' });
    return next(error);
  }
});

managementRouter.patch('/api/team/users/:id', manager, async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  const name = z.string().trim().min(1).max(191).optional().safeParse(req.body?.displayName);
  if (!name.success) return res.status(400).json({ error: 'invalid_user_update' });
  const displayName = name.data;
  const role = roleSchema.safeParse(req.body?.role); const active = z.boolean().safeParse(req.body?.active);
  const expectedSessionVersion = z.number().int().min(1).safeParse(req.body?.expectedSessionVersion);
  if (!uuidSchema.safeParse(id).success || !role.success || !active.success || !expectedSessionVersion.success) return res.status(400).json({ error: 'invalid_user_update' });
  let key: string;
  try { key = legacyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'team_user.access_update');
      if (duplicate) return { response: duplicate, event: null, targetId: id, accessChanged: false };
      const rows = await connection.rows('SELECT id,email,display_name,role,active,is_owner,(floor(extract(epoch from updated_at)*1000)::bigint) AS session_version FROM app_users WHERE id=? FOR UPDATE', [id]);
      const target = rows[0]; if (!target) throw Object.assign(new Error('User was not found.'), { status: 404, code: 'user_not_found' });
      if (Number(target.session_version) !== expectedSessionVersion.data) throw Object.assign(new Error('User access changed on another device; refresh before editing.'), { status: 409, code: 'user_version_conflict' });
      const currentRoles = await connection.rows('SELECT role::text AS role FROM user_roles WHERE user_id=? LIMIT 1 FOR UPDATE', [id]);
      const currentRole = currentRoles[0]?.role as Role | undefined;
      if (!mayGrantManagementRole(actor.is_owner, currentRole ?? null, role.data)) throw Object.assign(new Error('Only the PLAYPAUSE owner can promote another account to management.'), { status: 403, code: 'owner_required' });
      const isActive = Boolean(active.data);
      if (Boolean(target.is_owner) && (!isActive || role.data !== 'management')) throw Object.assign(new Error('The PLAYPAUSE owner account cannot be deactivated or demoted.'), { status: 409, code: 'owner_account_protected' });
      if ((target.role !== role.data || Boolean(target.active) !== isActive) && target.role === 'management' && (!isActive || role.data !== 'management')) {
        const counts = await connection.rows("SELECT COUNT(*) AS total FROM app_users WHERE role='management' AND active=TRUE");
        if (Number(counts[0]?.total || 0) <= 1) throw Object.assign(new Error('The last active manager cannot be deactivated or demoted.'), { status: 409, code: 'last_manager_protected' });
      }
      const accessChanged = target.role !== role.data || Boolean(target.active) !== isActive;
      const nameChanged = displayName !== undefined && displayName !== target.display_name;
      const nextVersion = accessChanged || nameChanged ? Math.max(Date.now(), Number(target.session_version) + 1) : Number(target.session_version);
      await connection.execute('UPDATE app_users SET role=?,active=?,display_name=?,updated_at=to_timestamp(?::double precision/1000) WHERE id=?', [role.data, isActive, displayName ?? target.display_name, nextVersion, id]);
      await connection.execute('INSERT INTO user_roles (user_id, role) VALUES (?, ?::pp_role) ON CONFLICT (user_id, role) DO NOTHING', [id, role.data]);
      await connection.execute('DELETE FROM user_roles WHERE user_id=? AND role::text <> ?', [id, role.data]);
      if (nameChanged) await writeAudit(connection, actor.id, 'user.display_name_updated', 'user', id, { displayName: target.display_name }, { displayName });
      const response = { user: { id, role: role.data, active: isActive, sessionVersion: nextVersion, ...(displayName !== undefined ? { name: displayName, displayName } : {}) } };
      const event = accessChanged ? (await writeEvent(connection, actor.id, 'user', id, 'access_updated', { id, role: role.data, active: isActive }, ['management']), true) : null;
      if (accessChanged) await writeAudit(connection, actor.id, 'user.access_updated', 'user', id, { role: target.role, active: Boolean(target.active) }, { role: role.data, active: isActive });
      await saveIdempotent(connection, key, actor.id, 'team_user.access_update', response);
      return { response, targetId: id, accessChanged, event };
    });
    if (result.accessChanged) revokeUserRealtime(result.targetId);
    if (result.event) publishCommittedEvent(result.event);
    return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'user_update_failed', message: error.message }); return next(error); }
});

managementRouter.get('/api/team/invites', manager, async (_req, res, next) => {
  try {
    const invites = await dbRows("SELECT i.id,i.email,i.role,i.expires_at,i.created_at,u.display_name AS invited_by_name FROM user_invites i JOIN app_users u ON u.id=i.invited_by WHERE i.accepted_at IS NULL AND i.expires_at>now() ORDER BY i.created_at DESC LIMIT 100");
    return res.json({ invites });
  } catch (error) { next(error); }
});

managementRouter.post('/api/team/invites', manager, async (req, res, next) => {
  const parsed = inviteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_invitation', details: parsed.error.issues.map((x) => x.message) });
  const email = parsed.data.email.toLowerCase(); const actor = userOf(req); const token = randomBytes(32).toString('base64url');
  if (!mayGrantManagementRole(actor.is_owner, null, parsed.data.role)) return res.status(403).json({ error: 'owner_required', message: 'Only the PLAYPAUSE owner can invite another management account.' });
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const users = await connection.rows('SELECT id FROM app_users WHERE email=? LIMIT 1', [email]);
      if (users.length) throw Object.assign(new Error('A PLAYPAUSE account already uses that verified email.'), { status: 409, code: 'account_already_exists' });
      const existing = await connection.rows('SELECT id FROM user_invites WHERE email=? AND accepted_at IS NULL AND expires_at>now() LIMIT 1 FOR UPDATE', [email]);
      if (existing.length) throw Object.assign(new Error('An active invitation already exists for that email. Cancel it before issuing another.'), { status: 409, code: 'active_invite_exists' });
      const id = randomUUID(); const expires = new Date(Date.now() + 7 * 86400000);
      await connection.execute('INSERT INTO user_invites (id,email,role,invited_by,expires_at,accepted_at) VALUES (?,?,?,?,?,NULL)', [id, email, parsed.data.role, actor.id, expires]);
      const event = (await writeEvent(connection, actor.id, 'user', id, 'invited', { email, role: parsed.data.role, expiresAt: expires }, ['management']), true);
      await writeAudit(connection, actor.id, 'user.invited', 'invitation', id, null, { email, role: parsed.data.role, expiresAt: expires });
      return { id, expires, event };
    });
    publishCommittedEvent(result.event);
    return res.status(201).json({ invite: { id: result.id, email, role: parsed.data.role, expiresAt: result.expires }, token, acceptancePath: `/auth/accept-invite?token=${encodeURIComponent(token)}` });
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'invite_create_failed', message: error.message }); return next(error); }
});

managementRouter.delete('/api/team/invites/:id', manager, async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!uuidSchema.safeParse(id).success) return res.status(400).json({ error: 'invalid_invite_id' });
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const rows = await connection.rows('SELECT id,email,role,accepted_at,expires_at FROM user_invites WHERE id=? FOR UPDATE', [id]);
      const invite = rows[0];
      if (!invite || invite.accepted_at || new Date(invite.expires_at).getTime() <= Date.now()) throw Object.assign(new Error('Active invitation was not found.'), { status: 404, code: 'active_invite_not_found' });
      await connection.execute('UPDATE user_invites SET expires_at=now() WHERE id=?', [id]);
      const event = (await writeEvent(connection, actor.id, 'user', id, 'invite_cancelled', { id }, ['management']), true);
      await writeAudit(connection, actor.id, 'user.invite_cancelled', 'invitation', id, { email: invite.email, role: invite.role }, null);
      return { event };
    });
    publishCommittedEvent(result.event); return res.status(204).end();
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code || 'invite_cancel_failed', message: error.message }); return next(error); }
});
