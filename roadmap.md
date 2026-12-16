# PLAYPAUSE migration roadmap

## Done
- Schema, pricing engine, kids tickets, café orders/payments, menu CRUD, image upload/serving, team accounts, role separation migration (0003), realtime DM privacy policy.
- Verified end-to-end in browser: sign-in (owner + scoped cashier), kids shift + ticket (60 min = 270.00 EGP) + checkout, café shift + order + kitchen status chain + settlement, menu category/item CRUD + photo upload + media serving, staff account creation.

## Open
- [ ] Resolve the current Kids Area/Dashboard errors, stabilize the automatic ticket-time check, and improve both page layouts without changing business rules.
- [ ] GitHub updates requested: explain the supported project-sync path; this agent cannot pull/fetch GitHub changes into Lovable.
- [ ] Create a Kids Area ticket format matching the uploaded reference; verify live pricing, hour-based duration, printing, timers, color indicators, ticket selection, expired-session handling, and search/history.
- [ ] Menu PDF import only handles UTF-8 text or PDF with pre-extracted `text`; PDF-only uploads return 422. Options: add a worker-compatible PDF text extractor, or document the txt/pre-extracted path with the user.
- [ ] Production runtime role equivalence for the API connection (verified only for `sandbox_exec` in dev).
- [x] Published-site 500 fixed: lazy DB connection (edge-safe env reads), SSR-safe browser storage, root/route head metadata; theme applied from the Assets reference set (top pill bar + horizontal nav shell, glass login card, dark-mode token fix). Publish + live checks pending confirmation after deploy.
- [ ] Remaining UI pages to spot-check: pricing, memberships, inventory, reports, audit, settings.
