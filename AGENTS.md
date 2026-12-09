<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

## PLAYPAUSE architecture decisions

- Staff roles are authoritative only in `public.user_roles` (enum `pp_role`); `app_users.role` is a display mirror kept in sync by `team.server.ts` and the signup trigger, and only the owner may grant the management role. Privilege checks (`requireUser`, `pp_has_any_role`, RLS) must read `user_roles`. Why: role-on-profile tables and manager self-promotion allow privilege escalation.
- Every privilege check that runs in the browser's realtime/RLS context must use the security-definer helpers (`pp_has_any_role`, `pp_is_active_user`); `pp_has_any_role` must also require an active `app_users` row, and policies must not query the caller's own role table directly. Why: inactive staff must lose direct database access without recursive policy evaluation.
- Media uploads land in the private `playpause-media` bucket under keys `playpause/<kind>/<uuid>.<ext>` (enforced by the menu item schema); `/api/public/media/<key>` verifies an active staff bearer, and clients fetch through authenticated requests into local object URLs. Why: private media must remain staff-only without breaking image display.
- Client API calls go through `/api/public/...` (the published-site auth bypass prefix); the dispatcher in `src/server/api/router.server.ts` strips the prefix and enforces bearer-auth roles per route.
- Direct messages are realtime-visible only to sender/recipient; channel messages by area role via the `pp_team_messages_read` policy.
- Staff sign in with username + password: `/api/auth/login` resolves username→email server-side and returns a session; new staff/owner get a synthetic `<username>@users.playpause.app` auth email. Invitations are no longer used in the UI. Why: no email provider and no email exposure to anonymous callers.
- Google and Lovable OAuth authenticate identity but never grant PLAYPAUSE access by themselves; access still requires an active `app_users` record and its authoritative `user_roles` assignment. Why: provider sign-in must not bypass manager-approved staff access.
- The Postgres connection in `src/server/db.server.ts` must stay lazily initialized (proxy, never a top-level `connection()` call), and every `process.env` read stays inside a function body. Why: the published worker injects env at request time, and module-scope initialization crashes every request with HTTP 500.
- Browser storage (`localStorage`/`sessionStorage`) is only read or written inside effects, handlers, or a try/catch-guarded initializer (`safeStored`). Why: any SSR/prerender pass has no `window`, and a throw there kills the worker response.
- App shell chrome (top pill bar + horizontal nav, login glass card) is styled by the token overrides in `src/client/styles.css`; the main `src/styles.css` redefines `--muted` on `html.dark body` as a background token, so the client stylesheet must keep its body-level overrides for text tokens in dark mode. Why: the two stylesheets use `--muted` with different semantics and the body-level definition wins by proximity.
