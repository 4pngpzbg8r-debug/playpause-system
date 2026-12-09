// Object storage helpers: uploads land in the project's private media bucket
// (public buckets are blocked in this workspace); images are streamed back
// through the /api/public/media/* server route.
export const MEDIA_BUCKET = 'playpause-media';

const MEDIA_KEY_PATTERN = /^playpause\/(?:menu|inventory)\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:png|jpg|webp)$/i;

export function isValidMediaObjectKey(imageKey: string): boolean {
  return MEDIA_KEY_PATTERN.test(imageKey);
}

export function publicImageUrl(imageKey: string): string {
  return `/api/public/media/${imageKey}`;
}

export function mediaUploadPath(kind: string, filename: string): string {
  // The menu item schema validates image keys as playpause/<kind>/<uuid>.<ext>;
  // uploads always pass a sanitized uuid.ext filename here.
  const safeName = filename.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120) || 'image';
  return `playpause/${kind}/${safeName}`;
}
