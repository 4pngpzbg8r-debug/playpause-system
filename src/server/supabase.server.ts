// Privileged Supabase client for server-side operations that must bypass
// row-level security after the caller has already been verified (employee
// account creation, admin lookups). Loaded lazily so the secret never reaches
// client bundles.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cached: SupabaseClient | null = null;

export function getSupabaseAdmin(): SupabaseClient {
  if (cached) return cached;
  const url = process.env['SUPABASE_URL'];
  const key = process.env['SUPABASE_SERVICE_ROLE_KEY'];
  if (!url || !key) throw new Error('PLAYPAUSE privileged backend client is unavailable.');
  cached = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return cached;
}
