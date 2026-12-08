// Bridge between the PLAYPAUSE UI and the hosted authentication service.
// The app keeps its own login screen; the session itself lives with the
// platform auth service and is attached to every API request as a bearer token.
import { supabase } from '@/integrations/supabase/client';

const lovableOAuthHosts = ['lovableproject.com', 'lovableproject-dev.com', 'lovable.app', 'gpt-eng.com', 'gptengineer.run'];

export function usesLovableOAuthBroker(hostname: string) {
  const host = hostname.toLowerCase();
  return host === 'localhost' || lovableOAuthHosts.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export async function getAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

export async function authUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user?.id ?? null;
}

export async function signInWithPassword(email: string, password: string) {
  return supabase.auth.signInWithPassword({ email, password });
}

async function postJson(path: string, body: unknown) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload?.message || 'Request failed');
  return payload;
}

// Username (or email) + password sign-in; the server resolves the username.
export async function signInWithUsername(login: string, password: string) {
  const tokens = await postJson('/api/public/auth/login', { login, password });
  const { error } = await supabase.auth.setSession({ access_token: tokens.access_token, refresh_token: tokens.refresh_token });
  if (error) throw new Error(error.message);
}

export async function setupOwnerAccount(username: string, displayName: string, password: string) {
  await postJson('/api/public/auth/setup-owner', { username, displayName, password });
  await signInWithUsername(username, password);
}

export async function signUpAccount(email: string, password: string, fullName: string) {
  return supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName }, emailRedirectTo: window.location.origin },
  });
}

export async function requestPasswordReset(email: string) {
  return supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}` });
}

export async function updatePassword(newPassword: string, currentPassword?: string) {
  if (currentPassword) {
    const { error } = await supabase.auth.updateUser({ password: newPassword, current_password: currentPassword });
    return { error };
  }
  return supabase.auth.updateUser({ password: newPassword });
}

export async function updateOwnEmail(email: string) {
  return supabase.auth.updateUser({ email });
}

export async function signOutEverywhere() {
  await supabase.auth.signOut();
}
