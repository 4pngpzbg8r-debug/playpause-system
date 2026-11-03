import { createFileRoute } from '@tanstack/react-router';

// Streams menu/inventory images from the private media bucket. Keys are
// server-generated and unguessable; image bytes contain no private data.
export const Route = createFileRoute('/api/public/media/$')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const key = params._splat || '';
        if (!key || key.includes('..') || key.length > 300) {
          return Response.json({ error: 'invalid_media_key' }, { status: 400 });
        }
        try {
          const { getSupabaseAdmin } = await import('@/server/supabase.server');
          const { MEDIA_BUCKET } = await import('@/server/api/storage.server');
          const { data, error } = await getSupabaseAdmin().storage.from(MEDIA_BUCKET).download(key);
          if (error || !data) return Response.json({ error: 'media_not_found' }, { status: 404 });
          return new Response(data, {
            headers: {
              'Content-Type': data.type || 'application/octet-stream',
              'Cache-Control': 'public, max-age=86400, immutable',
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
