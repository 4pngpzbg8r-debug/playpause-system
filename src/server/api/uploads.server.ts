import { randomUUID } from 'node:crypto';
import { json, requireUser } from '@/server/http.server';
import { MEDIA_BUCKET, mediaUploadPath, publicImageUrl } from '@/server/api/storage.server';
import type { ApiRoute } from '@/server/api/router.server';

const MAX_BYTES = 8 * 1024 * 1024;
const WINDOW_MS = 15 * 60_000;
// Per-isolate, per-actor fixed windows. Count attempts, including rejected uploads.
const attempts = new Map<string, { count: number; expires: number }>();

function imageType(bytes: Uint8Array) {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) return { mime: 'image/png', ext: 'png' };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) return { mime: 'image/webp', ext: 'webp' };
  return null;
}

async function uploadImage(request: Request): Promise<Response> {
  const actor = await requireUser(request, ['management']);
  const now = Date.now();
  for (const [key, value] of attempts) if (value.expires <= now) attempts.delete(key);
  const window = attempts.get(actor.id) || { count: 0, expires: now + WINDOW_MS };
  attempts.set(actor.id, window);
  if (++window.count > 20) return json({ error: 'image_upload_rate_limited' }, 429);

  let form: FormData;
  try { form = await request.formData(); }
  catch { return json({ error: 'invalid_image_upload' }, 400); }

  let file: File | undefined;
  let kind: FormDataEntryValue | undefined;
  let files = 0;
  let fields = 0;
  let parts = 0;
  let invalid = false;
  for (const [name, value] of form.entries()) {
    parts++;
    if (typeof value === 'string') {
      fields++;
      // Multer's default field-size and field-name-size limits.
      if (new TextEncoder().encode(value).length > 1024 * 1024 || new TextEncoder().encode(name).length > 100) invalid = true;
      if (name === 'kind') kind = value;
    } else {
      files++;
      if (name !== 'file') invalid = true;
      else file = value;
    }
  }
  if (files > 1 || fields > 1 || parts > 2 || invalid) return json({ error: 'invalid_image_upload' }, 400);
  if (file && file.size > MAX_BYTES) return json({ error: 'image_too_large', message: 'Product photos are limited to 8 MiB.' }, 413);
  if (!file || (kind !== 'inventory' && kind !== 'menu' && kind !== 'membership')) return json({ error: 'image_and_kind_required' }, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const actual = imageType(bytes);
  if (!actual || file.type !== actual.mime) return json({ error: 'unsupported_image', message: 'Use a valid PNG, JPEG or WebP photo.' }, 400);

  let admin: ReturnType<typeof import('@/server/supabase.server').getSupabaseAdmin>;
  try { admin = (await import('@/server/supabase.server')).getSupabaseAdmin(); }
  catch { return json({ error: 'storage_unavailable', message: 'Durable project storage is unavailable; no image was saved.' }, 503); }
  const imageKey = mediaUploadPath(kind, `${randomUUID()}.${actual.ext}`);
  try {
    const { error } = await admin.storage.from(MEDIA_BUCKET).upload(imageKey, bytes, { contentType: actual.mime, upsert: false });
    if (error) return json({ error: 'storage_upload_failed', message: 'The photo upload was not confirmed by project storage.' }, 502);
    return json({ imageKey, imageUrl: publicImageUrl(imageKey), contentType: actual.mime, bytes: file.size }, 201);
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return json({ error: 'storage_timeout', message: 'The image upload timed out; no photo was confirmed.' }, 504);
    return json({ error: 'storage_upload_failed', message: 'The photo upload was not confirmed by project storage.' }, 502);
  }
}

export const routes: ApiRoute[] = [
  { method: 'POST', pattern: '/api/uploads/images', handler: ({ request }) => uploadImage(request) },
];
