// Object storage helpers: uploads land in the project's private media bucket
// (public buckets are blocked in this workspace); images are streamed back
// through the /api/public/media/* server route.
export const MEDIA_BUCKET = 'playpause-media';

export function publicImageUrl(imageKey: string): string {
  return `/api/public/media/${imageKey}`;
}

export function mediaUploadPath(kind: string, filename: string): string {
  // The menu item schema validates image keys as playpause/<kind>/<uuid>.<ext>;
  // uploads always pass a sanitized uuid.ext filename here.
  const safeName = filename.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120) || 'image';
  return `playpause/${kind}/${safeName}`;
}
