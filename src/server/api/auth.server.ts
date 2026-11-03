import { z } from 'zod';
import { withTransaction } from '../db.server';
import { readJson, requireUser, writeAudit } from '../http.server';
import type { ApiRoute } from './router.server';

const credentials = z.object({
  displayName: z.string().trim().min(1).max(191).optional(),
  password: z.string().min(12).max(128).optional(),
  currentPassword: z.string().min(1).max(128).optional(),
}).strict().refine(input => input.displayName !== undefined || input.password !== undefined);

const usernameRule = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/);
const loginSchema = z.object({ login: z.string().trim().min(1).max(191), password: z.string().min(1).max(128) }).strict();
const ownerSchema = z.object({ username: usernameRule, displayName: z.string().trim().min(1).max(191), password: z.string().min(8).max(128) }).strict();
export const syntheticEmail = (username: string) => `${username.toLowerCase()}@users.playpause.app`;

function publicAuthClient() {
  return import('@supabase/supabase-js').then(({ createClient }) => createClient(process.env['SUPABASE_URL']!, process.env['SUPABASE_PUBLISHABLE_KEY']!, { auth: { persistSession: false, autoRefreshToken: false } }));
}

export const routes: ApiRoute[] = [
  { method: 'POST', pattern: '/api/auth/login', handler: async ({ request }) => {
    // Username (or email) + password sign-in. The username→email lookup stays
    // on the server so account emails are never exposed to anonymous callers.
    const parsed = loginSchema.safeParse(await readJson(request));
    const denied = () => Response.json({ error: 'invalid_credentials', message: 'Incorrect username or password.' }, { status: 401 });
    if (!parsed.success) return denied();
    const { login, password } = parsed.data;
    let email = login.toLowerCase();
    if (!email.includes('@')) {
      const { first } = await import('../db.server');
      const found = await first<{ email: string | null }>('SELECT email FROM app_users WHERE lower(username) = ? AND active = TRUE LIMIT 1', [email]);
      if (!found?.email) return denied();
      email = found.email;
    }
    const client = await publicAuthClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error || !data.session) return denied();
    return Response.json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
  } },
  { method: 'POST', pattern: '/api/auth/setup-owner', handler: async ({ request }) => {
    const parsed = ownerSchema.safeParse(await readJson(request));
    if (!parsed.success) return Response.json({ error: 'invalid_owner', message: 'Username: 3–32 letters, numbers, dot, dash or underscore. Password: at least 8 characters.' }, { status: 400 });
    const { first, execute } = await import('../db.server');
    const state = await first<{ setup_complete: boolean }>('SELECT setup_complete FROM app_state WHERE id = 1');
    const users = await first<{ total: string }>('SELECT COUNT(*) AS total FROM app_users');
    if (!state || state.setup_complete || Number(users?.total || 0) > 0) return Response.json({ error: 'setup_closed', message: 'The owner account already exists.' }, { status: 409 });
    const { getSupabaseAdmin } = await import('../supabase.server');
    const created = await getSupabaseAdmin().auth.admin.createUser({ email: syntheticEmail(parsed.data.username), password: parsed.data.password, email_confirm: true, user_metadata: { full_name: parsed.data.displayName } });
    if (created.error || !created.data.user) return Response.json({ error: 'owner_create_failed', message: created.error?.message || 'Account creation failed.' }, { status: 400 });
    await execute('UPDATE app_users SET username = ?, display_name = ?, updated_at = clock_timestamp() WHERE id = ?', [parsed.data.username, parsed.data.displayName, created.data.user.id]);
    return Response.json({ ok: true }, { status: 201 });
  } },
  { method: 'GET', pattern: '/api/me', handler: async ({ request }) => {
    // Identity probe: callable without a token so the client can tell an
    // unconfigured system (owner setup screen) from a plain signed-out visit.
    const header = request.headers.get('Authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (token && token.length <= 4096) {
      try {
        const { getSupabaseAdmin } = await import('@/server/supabase.server');
        const { data } = await getSupabaseAdmin().auth.getUser(token);
        const uid = data?.user?.id;
        if (uid) {
          const { first } = await import('../db.server');
          const found = await first<Record<string, unknown>>('SELECT id, email, username, display_name, role, active, is_owner, created_at FROM app_users WHERE id = ? LIMIT 1', [uid]);
          if (found && found.active) {
            return Response.json({ authenticated: true, user: { id: found.id, email: found.email, username: found.username, name: found.display_name, role: found.role, isOwner: Boolean(found.is_owner), hasLocalPassword: false, authMethod: 'email', createdAt: found.created_at } });
          }
          const { rows } = await import('../db.server');
          const [state] = await rows<{ setup_complete: boolean }>('SELECT setup_complete FROM app_state WHERE id = 1');
          const [{ total }] = await rows<{ total: string }>('SELECT COUNT(*) AS total FROM app_users WHERE active = TRUE');
          if (state && !state.setup_complete && Number(total) === 0) return Response.json({ authenticated: true, user: null, setupRequired: true });
          return Response.json({ authenticated: true, user: null, accountNotAssigned: true });
        }
      } catch (error) { console.error('[playpause-api]', error); }
    }
    const { first } = await import('../db.server');
    const state = await first<{ setup_complete: boolean }>('SELECT setup_complete FROM app_state WHERE id = 1');
    const owners = await first<{ total: string }>('SELECT COUNT(*) AS total FROM app_users WHERE active = TRUE');
    if (state && !state.setup_complete && Number(owners?.total || 0) === 0) return Response.json({ authenticated: false, setupRequired: true });
    return Response.json({ authenticated: false });
  } },
  { method: 'POST', pattern: '/api/logout', handler: () => Response.json({ ok: true }) },
  { method: 'POST', pattern: '/api/auth/local-credentials', handler: async ({ request }) => {
    const actor = await requireUser(request);
    const parsed = credentials.safeParse(await readJson(request));
    if (!parsed.success) return Response.json({ error: 'invalid_local_credentials', message: 'Use a display name of 1–191 characters and a password of at least 12 characters.' }, { status: 400 });
    const { displayName, password, currentPassword } = parsed.data;
    if (!currentPassword || !actor.email) return Response.json({ error: 'current_password_required', message: 'Enter the current password before changing local credentials.' }, { status: 403 });
    const { createClient } = await import('@supabase/supabase-js');
    const verification = createClient(process.env['SUPABASE_URL']!, process.env['SUPABASE_PUBLISHABLE_KEY']!, { auth: { persistSession: false, autoRefreshToken: false } });
    const verified = await verification.auth.signInWithPassword({ email: actor.email!, password: currentPassword });
    if (verified.error || verified.data.user?.id !== actor.id) return Response.json({ error: 'current_password_required', message: 'Enter the current password before changing local credentials.' }, { status: 403 });
    try {
      const user = await withTransaction(async tx => {
        const current = await tx.first('SELECT id,email,username,display_name,role,active,is_owner FROM app_users WHERE id=? FOR UPDATE', [actor.id]);
        if (!current || !current.active) throw Object.assign(new Error('Only an active account can set local credentials.'), { status: 403, code: 'inactive_account' });
        if (password !== undefined) {
          const { getSupabaseAdmin } = await import('../supabase.server');
          const result = await getSupabaseAdmin().auth.admin.updateUserById(actor.id, { password });
          if (result.error) throw Object.assign(new Error(result.error.message), { status: 400, code: 'credentials_update_failed' });
        }
        if (displayName !== undefined) await tx.execute('UPDATE app_users SET display_name=?,updated_at=clock_timestamp() WHERE id=?', [displayName, actor.id]);
        await writeAudit(tx, actor.id, 'auth.local_credentials_updated', 'user', actor.id,
          { displayName: current.display_name }, { displayName: displayName ?? current.display_name, passwordChanged: password !== undefined, isOwner: Boolean(current.is_owner) });
        return { id: current.id, email: current.email, username: current.username, name: displayName ?? current.display_name, role: current.role, active: Boolean(current.active), isOwner: Boolean(current.is_owner) };
      });
      return Response.json({ ok: true, username: user.username, isOwner: user.isOwner, user });
    } catch (error: unknown) {
      const failure = error as { status?: number; code?: string; message?: string };
      if (failure.status) return Response.json({ error: failure.code || 'credentials_update_failed', message: failure.message }, { status: failure.status });
      throw error;
    } finally {
      // The verification session is never returned to the caller or persisted.
      await verification.auth.signOut({ scope: 'local' }).catch(() => {});
    }
  } },
];
