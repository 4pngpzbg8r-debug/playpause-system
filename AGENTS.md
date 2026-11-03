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

- Staff roles are authoritative only in `public.user_roles` (enum `pp_role`); `app_users.role` is a display mirror kept in sync by `team.server.ts` and the signup trigger. Privilege checks (`requireUser`, `pp_has_any_role`, RLS) must read `user_roles`. Why: role-on-profile tables allow privilege escalation.
- Every privilege check that runs in the browser's realtime/RLS context must use the security-definer helpers (`pp_has_any_role`, `pp_is_active_user`); never query the caller's own role table inside a policy body. Why: recursive policy evaluation.
- Media uploads land in the private `playpause-media` bucket under keys `playpause/<kind>/<uuid>.<ext>` (enforced by the menu item schema) and are served via `/api/public/media/<key>`; the bucket cannot be public in this workspace.
- Client API calls go through `/api/public/...` (the published-site auth bypass prefix); the dispatcher in `src/server/api/router.server.ts` strips the prefix and enforces bearer-auth roles per route.
- Direct messages are realtime-visible only to sender/recipient; channel messages by area role via the `pp_team_messages_read` policy.
- Staff sign in with username + password: `/api/auth/login` resolves username→email server-side and returns a session; new staff/owner get a synthetic `<username>@users.playpause.app` auth email. Invitations are no longer used in the UI. Why: no email provider and no email exposure to anonymous callers.
