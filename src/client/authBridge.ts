// Bridge between the PLAYPAUSE UI and the hosted authentication service.
// The app keeps its own login screen; the session itself lives with the
// platform auth service and is attached to every API request as a bearer token.
import { supabase } from '@/integrations/supabase/client';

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
