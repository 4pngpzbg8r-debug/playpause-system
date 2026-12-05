# PLAYPAUSE migration roadmap

## Done
- Schema, pricing engine, kids tickets, café orders/payments, menu CRUD, image upload/serving, team accounts, role separation migration (0003), realtime DM privacy policy.
- Verified end-to-end in browser: sign-in (owner + scoped cashier), kids shift + ticket (60 min = 270.00 EGP) + checkout, café shift + order + kitchen status chain + settlement, menu category/item CRUD + photo upload + media serving, staff account creation.
- Unified the former Sunset and separate dark-mode choices into one reference-based dark theme while preserving Light Claymorphism; legacy appearance preferences migrate automatically.
- Expanded browser realtime subscriptions to cover payments, pricing/configuration, inventory items/recipes/stocktakes, message read receipts, imports, audit history, and authoritative role changes.
- Added migration 0005 to publish the missing realtime tables, restrict message/read-receipt visibility, and prevent deactivated accounts from retaining realtime role/message access.
- Added persistent low-stock alert episodes with automatic resolution, management acknowledgement, audit records, and cross-device refresh through inventory realtime updates (migration 0006).
- Added an account-scoped IndexedDB outbox for eligible idempotent JSON mutations. Queued actions remain visibly unconfirmed, replay in order only under the original signed-in account, and can be manually retried or discarded after a permanent server rejection; credential/team actions and file uploads are excluded.
- Added a direct UTF-8 TXT menu-import path and made the raw-PDF text-extraction limitation explicit in the manager UI; staged changes still require review and confirmation.
- Compared all files in the supplied `Source` folder and `Source.zip`; the 47 files match by name, size, and SHA-256, including the dark-theme reference image.
- Added café service-charge and VAT settings for managers, each independently enabled and capped at 100%; the calculator applies both to the discounted pre-fee subtotal with integer rounding.
- New café orders persist the applied rate and amount snapshots. Adding items recalculates from the subtotal using the order's saved rates, so later settings changes do not alter open orders or compound fees; receipt previews/prints display the saved values and retain legacy receipt-field compatibility.
- Added a management-only filtered financial CSV export (business-date range, area, business type, payment/refund kind, and payment method), with timezone-aware boundaries, a 366-day/10,000-row cap, CSV quoting, and spreadsheet-formula protection.
- Extended shift summaries with card/other payment and refund breakdowns. Existing shift-close reconciliation remains cash/InstaPay only; the payment/refund records themselves continue to be persisted individually.
- Fixed the production preview command to serve the generated Cloudflare worker with Wrangler rather than Vite's incompatible static preview. The previously missing login wallpaper is now bundled from the user's supplied reference image and restored on the login screen using the original dark overlay treatment.
- Fixed unknown browser deep links to redirect to the single-page app root without intercepting API, asset, or file requests; added regression coverage.
- Lazy-loaded operational screens and the messenger widget with an accessible reduced-motion-aware loading state. The route entry chunk fell from 260.99 KB to 51.20 KB; page modules are fetched only when used.

## Open
- [ ] Replace the login wallpaper with the latest user-uploaded PLAYPAUSE team image and verify desktop/mobile crop.
- [ ] Browser-level IndexedDB persistence was verified across a page reload; live offline-to-online replay still needs an authenticated API and database to validate.
- [ ] No parent/guardian portal routes or integration were found in the current source tree.
- [ ] Apply and verify migrations 0005-0007 against the actual Supabase/PostgreSQL environment, including RLS/realtime, low-stock triggers, and café fee/order snapshots. The local environment lacks `SUPABASE_SERVICE_ROLE_KEY` and the Supabase CLI, so live database changes cannot be applied or validated here.
- [ ] Raw PDF text extraction and OCR are unavailable in the edge worker. The manager UI now directs users to upload a UTF-8 TXT export or provide extracted PDF text; scanned/image-only PDFs remain unsupported.
- [ ] Production runtime role equivalence for the API connection (verified only for `sandbox_exec` in dev).
- [x] Published-site 500 fixed: lazy DB connection (edge-safe env reads), SSR-safe browser storage, root/route head metadata; theme applied from the Assets reference set (top pill bar + horizontal nav shell, glass login card, dark-mode token fix). Publish + live checks pending confirmation after deploy.
- [ ] Remaining UI pages to spot-check: pricing, memberships, inventory, reports, audit, settings.
- [x] Pushed source and migrations to the Lovable-connected `main` branch (commits `5807b1a` and `b65cbab`).
- [x] Published the Lovable app after authenticating the project editor. Live homepage and API return 200; deep links redirect to the app root and the bundled wallpaper is served successfully.

## Latest validation
- The previously mismatched bundled login wallpaper was replaced with the exact supplied `IMG_8900.PNG` reference asset; the repository copy now has the same SHA-256 as the source reference.
- Final fallback hardening now redirects direct browser and wildcard GET requests for unknown app pages while preserving API, asset, file, and non-GET requests.
- `npm test`: 9 test files, 29 tests passed.
- `npx tsc --noEmit`: passed.
- `npm run build`: passed; production Cloudflare worker generated successfully.
- Local production preview: homepage 200, exact login wallpaper 200 with 5,039,786-byte body, `/dashboard` 302 to `/`, and `/cafe/orders/123` 302 to `/`.
- Live Lovable publication: homepage 200, `/api/public/me` 200, exact login wallpaper 200 with 5,039,786-byte body, and `/dashboard` 302 to `/`. Published live URL: https://playpause-system.lovable.app/
- `npm test`: 9 files, 28 tests passed; the focused route-fallback tests cover unknown document paths and API/assets/non-GET exclusions.
- `npm run build`: passed; the login wallpaper is bundled locally. Page modules are split into on-demand chunks; the core `index` chunk remains 596.14 KB minified (177.16 KB gzip), so Vite still reports the core-chunk-size warning.
- `npx tsc --noEmit` passes; focused ESLint for `src/server.ts`, `src/server/appFallback.ts`, and `src/test/appFallback.test.ts` passes; `git diff --check` passes. Broader linting of pre-existing compact files still reports formatting/`any` findings.
- Local browser verification confirmed the sign-in screen renders and IndexedDB outbox data survives a page reload. API workflow checks and authenticated replay are blocked by missing `SUPABASE_SERVICE_ROLE_KEY`.
- Café settings, payment/refund export, and shift summaries were not live-tested because the database credential is unavailable. No migrations were applied; the local environment has no Supabase CLI or server credential.
- Local production preview at `http://127.0.0.1:8082` renders the sign-in page and serves the bundled wallpaper (both HTTP 200). Its `/api/public/me` request returns HTTP 500 because `SUPABASE_SERVICE_ROLE_KEY` is not configured in the local preview environment.
- Fresh Wrangler preview at `http://127.0.0.1:8083` renders the sign-in page; `/dashboard` and `/cafe/orders/123` return a 302 to `/`, the wallpaper returns 200, and `/api/public/me` remains unaffected by the app fallback (local API still returns 500 without the server key). After Lovable publication, the live homepage and `/api/public/me` return 200, deep links redirect to `/`, and the restored wallpaper returns 200.
