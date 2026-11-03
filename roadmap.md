# PLAYPAUSE migration roadmap

## Done
- Schema, pricing engine, kids tickets, café orders/payments, menu CRUD, image upload/serving, team accounts, role separation migration (0003), realtime DM privacy policy.
- Verified end-to-end in browser: sign-in (owner + scoped cashier), kids shift + ticket (60 min = 270.00 EGP) + checkout, café shift + order + kitchen status chain + settlement, menu category/item CRUD + photo upload + media serving, staff account creation.

## Open
- [ ] Menu PDF import only handles UTF-8 text or PDF with pre-extracted `text`; PDF-only uploads return 422. Options: add a worker-compatible PDF text extractor, or document the txt/pre-extracted path with the user.
- [ ] Production runtime role equivalence for the API connection (verified only for `sandbox_exec` in dev).
- [ ] Publish + post-publish checks (secrets, redirects on the live domain).
- [x] Username + password login (invites removed); sync status + last-updated indicator.
- [ ] Remaining UI pages to spot-check: pricing, memberships, inventory, reports, audit, settings.
