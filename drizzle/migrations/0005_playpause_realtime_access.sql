-- Keep realtime authorization aligned with server-side access after a staff
-- account is deactivated, and publish the operational tables the client reads.

create or replace function public.pp_has_any_role(roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_roles r
    join public.app_users u on u.id = r.user_id and u.active
    where r.user_id = auth.uid() and r.role::text = any(roles)
  );
$$;

drop policy pp_team_messages_read on public.team_messages;
create policy pp_team_messages_read
  on public.team_messages
  for select
  to authenticated
  using (
    public.pp_is_active_user()
    and (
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
    )
  );

drop policy pp_active_read on public.team_message_reads;
create policy pp_team_message_reads_read
  on public.team_message_reads
  for select
  to authenticated
  using (
    public.pp_is_active_user()
    and (
      user_id = auth.uid()
      or exists (
        select 1
        from public.team_messages m
        where m.id = message_id
          and (
            m.sender_id = auth.uid()
            or m.recipient_id = auth.uid()
            or (
              m.recipient_id is null
              and (
                m.channel = 'team'
                or (m.channel = 'kids' and public.pp_has_any_role(array['management','kids_cashier']))
                or (m.channel = 'cafe' and public.pp_has_any_role(array['management','cafe_cashier']))
              )
            )
          )
      )
    )
  );

do $$
declare
  table_name text;
begin
  foreach table_name in array array[
    'payments',
    'pricing_config',
    'app_state',
    'inventory_items',
    'inventory_recipes',
    'inventory_recipe_lines',
    'inventory_stocktakes',
    'inventory_stocktake_lines',
    'team_message_reads',
    'app_users',
    'user_roles',
    'menu_imports',
    'menu_import_items',
    'audit_log'
  ]
  loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end
$$;
