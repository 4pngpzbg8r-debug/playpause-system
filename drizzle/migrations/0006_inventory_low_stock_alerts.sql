create table public.inventory_alerts (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.inventory_items(id) on delete cascade,
  current_quantity numeric(12,3) not null,
  reorder_level numeric(12,3),
  opened_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  resolved_at timestamptz,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);

create unique index inventory_alerts_one_open_item_idx
  on public.inventory_alerts (item_id)
  where resolved_at is null;
create index inventory_alerts_opened_idx
  on public.inventory_alerts (opened_at desc)
  where resolved_at is null;

alter table public.inventory_alerts enable row level security;
grant select on public.inventory_alerts to authenticated;
grant all on public.inventory_alerts to postgres, sandbox_exec, service_role;

create policy pp_mgmt_read_all
  on public.inventory_alerts
  for select
  to authenticated
  using (public.pp_has_any_role(array['management']));

create or replace function public.pp_sync_inventory_low_stock_alert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.active and new.reorder_level is not null and new.quantity <= new.reorder_level then
    insert into public.inventory_alerts (item_id, current_quantity, reorder_level)
    values (new.id, new.quantity, new.reorder_level)
    on conflict (item_id) where resolved_at is null
    do update set
      current_quantity = excluded.current_quantity,
      reorder_level = excluded.reorder_level,
      version = public.inventory_alerts.version + 1,
      updated_at = now();
  else
    update public.inventory_alerts
    set current_quantity = new.quantity,
        reorder_level = new.reorder_level,
        resolved_at = coalesce(resolved_at, now()),
        version = version + 1,
        updated_at = now()
    where item_id = new.id and resolved_at is null;
  end if;

  return new;
end;
$$;

create trigger inventory_items_sync_low_stock_alert
  after insert or update of quantity, reorder_level, active
  on public.inventory_items
  for each row
  execute function public.pp_sync_inventory_low_stock_alert();

insert into public.inventory_alerts (item_id, current_quantity, reorder_level)
select id, quantity, reorder_level
from public.inventory_items
where active and reorder_level is not null and quantity <= reorder_level
on conflict (item_id) where resolved_at is null do nothing;

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'inventory_alerts'
  ) then
    alter publication supabase_realtime add table public.inventory_alerts;
  end if;
end
$$;
