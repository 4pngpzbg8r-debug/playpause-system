import { createFileRoute } from '@tanstack/react-router';

// Streams menu/inventory images from the private media bucket. Keys are
// server-generated and unguessable; image bytes contain no private data.
export const Route = createFileRoute('/api/public/media/$')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const { requireUser, errorResponse } = await import('@/server/http.server');
        try {
          await requireUser(request);
        } catch (error) {
          return errorResponse(error);
        }
        const key = params._splat || '';
        const { MEDIA_BUCKET, isValidMediaObjectKey } = await import('@/server/api/storage.server');
        if (!isValidMediaObjectKey(key)) {
          return Response.json({ error: 'invalid_media_key' }, { status: 400 });
        }
        try {
          const { getSupabaseAdmin } = await import('@/server/supabase.server');
          const { data, error } = await getSupabaseAdmin().storage.from(MEDIA_BUCKET).download(key);
          if (error || !data) return Response.json({ error: 'media_not_found' }, { status: 404 });
          return new Response(data, {
            headers: {
              'Content-Type': data.type || 'application/octet-stream',
              'Cache-Control': 'private, no-store',
            },
          });
        } catch (error) {
          console.error('[playpause-media]', error);
          return Response.json({ error: 'media_unavailable' }, { status: 503 });
        }
      },
    },
  },
});
