import { createFileRoute } from '@tanstack/react-router';
import { handleApiRequest } from '@/server/api/router.server';

type Ctx = { request: Request; params: Record<string, string | undefined> };

const handler = async (ctx: Ctx) => handleApiRequest(ctx.request, ctx.params);

export const Route = createFileRoute('/api/public/$')({
  server: {
    handlers: {
      GET: handler,
      POST: handler,
      PUT: handler,
      PATCH: handler,
      DELETE: handler,
      OPTIONS: handler,
    },
  },
});
