-- PLAYPAUSE: authoritative staff roles move to a dedicated table, and direct
-- messages become visible in realtime only to their participants.
-- app_users.role remains as a display mirror kept in sync by application code;
-- every privilege check (RLS helpers and server-side role gates) now reads
-- public.user_roles.

-- 1) Dedicated role table (the only authoritative role store).
create type public.pp_role as enum ('management','kids_cashier','cafe_cashier');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.pp_role not null,
  unique (user_id, role)
);

grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;

alter table public.user_roles enable row level security;

create policy "user_roles_self_read"
  on public.user_roles
  for select
  to authenticated
  using (auth.uid() = user_id);

-- 2) Backfill existing staff roles.
insert into public.user_roles (user_id, role)
select id, role::public.pp_role from public.app_users
on conflict (user_id, role) do nothing;

-- 3) Privilege helpers now read the dedicated table.
create or replace function public.pp_has_any_role(roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role::text = any(roles)
  );
$$;

-- 4) Signup trigger assigns the role row alongside the profile row.
create or replace function public.playpause_on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pending record;
  has_owner boolean;
  assigned_role text;
  is_active boolean;
  owner_flag boolean;
begin
  select exists (select 1 from public.app_users where is_owner) into has_owner;
  if not has_owner then
    assigned_role := 'management';
    is_active := true;
    owner_flag := true;
  else
    select * into pending
      from public.user_invites
      where lower(email) = lower(new.email) and accepted_at is null and expires_at > now()
      order by created_at desc limit 1;
    if found then
      assigned_role := pending.role;
      is_active := true;
      owner_flag := false;
      update public.user_invites set accepted_at = now() where id = pending.id;
    else
      assigned_role := 'kids_cashier';
      is_active := false;
      owner_flag := false;
    end if;
  end if;

  insert into public.app_users (id, email, display_name, role, active, is_owner)
  values (new.id, lower(new.email), coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), assigned_role, is_active, owner_flag)
  on conflict (id) do update
    set display_name = excluded.display_name, updated_at = now();

  insert into public.user_roles (user_id, role)
  values (new.id, assigned_role::public.pp_role)
  on conflict (user_id, role) do nothing;

  return new;
end;
$$;

-- 5) Realtime: direct messages stay between their participants; channel
-- messages remain visible to the staff of that area only.
drop policy pp_active_read on public.team_messages;

create policy pp_team_messages_read
  on public.team_messages
  for select
  to authenticated
  using (
    sender_id = auth.uid()
    or recipient_id = auth.uid()
    or (
      recipient_id is null
      and (
        channel = 'team'
        or (channel = 'kids' and public.pp_has_any_role(array['management','kids_cashier']))
        or (channel = 'cafe' and public.pp_has_any_role(array['management','cafe_cashier']))
      )
    )
  );
