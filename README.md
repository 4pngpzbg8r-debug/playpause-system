# Playpause System

The ultimate goal is to deliver a fully functional, maintainable, internet-accessible business management system with persistent data storage, reliable cross-device synchronization, configurable pricing, membership management, intelligent menu importing, and the original visual identity preserved.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://playpause-system.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/0be96235-167e-445c-9bbb-731cb88b37dc).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

### Production preview

To preview the Cloudflare worker build locally, build first and then start the
generated worker with Wrangler:

```sh
npm run build
npm run preview
```

### Vercel deployment

Vercel uses the separate `vercel-build` script and Nitro's Vercel preset; the
default `build` script remains the Cloudflare worker build. Configure these
Vercel environment variables for the application:

- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (server-only secret)
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

Never expose the service-role key through a `VITE_*` variable.

### Authentication

Google sign-in is enabled by default. Set `VITE_GOOGLE_OAUTH_ENABLED=false` at
build time to hide it. Configure the Google OAuth provider and its client secret
in the connected auth provider's secure settings. Never put the OAuth client
secret in a `VITE_*` variable.

Staff sign in with their PLAYPAUSE username and password. On a fresh database,
the first-owner setup screen lets you create those credentials; there are no
shared default credentials. Google identity alone does not grant system access.

### Café invoice charges

Managers can configure the Café service charge and VAT independently under
Settings. Both are off by default; enabling either applies the configured rate
to new orders. Each order keeps its original rates and calculated amounts, so
later settings changes do not rewrite historical invoices. Apply database
migration `0005_cafe_service_charge_vat` before deploying this functionality.
