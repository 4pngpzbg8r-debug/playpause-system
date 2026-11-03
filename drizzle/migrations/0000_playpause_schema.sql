-- PLAYPAUSE Operating System — hosted schema (Postgres)
-- Faithful port of the original MySQL business schema, reconstructed from the
-- application's SQL usage. Column names are preserved exactly; JSON snapshots
-- remain JSONB; money stays in integer minor units; stock stays in decimal
-- with three fractional digits (the app computes milli-units).

create extension if not exists "pgcrypto";

-- ───────────────────────── Core state ─────────────────────────

create table public.app_state (
  id integer primary key,
  setup_complete boolean not null default false,
  memberships_enabled boolean not null default false,
  pricing_version integer not null default 1
);

create table public.pricing_config (
  id integer primary key,
  currency char(3) not null default 'EGP',
  timezone text not null default 'Africa/Cairo',
  interval_minutes smallint not null default 30,
  interval_rates jsonb not null default '[]',
  promotions jsonb not null default '[]',
  membership_enabled boolean not null default false,
  membership_discount_percent numeric not null default 0,
  sibling_discount_percent numeric default 10,
  companion_free_count smallint default 1,
  companion_fee_minor bigint default 5000,
  overtime_grace_minutes smallint default 15,
  overtime_half_hour_minor bigint,
  version integer not null default 1
);

-- ───────────────────────── Identity & team ─────────────────────────

create table public.app_users (
  id uuid primary key,
  email text,
  username text unique,
  display_name text not null,
  role text not null check (role in ('management','kids_cashier','cafe_cashier')),
  active boolean not null default true,
  is_owner boolean not null default false,
  permissions_json jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.user_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  role text not null check (role in ('management','kids_cashier','cafe_cashier')),
  invited_by uuid not null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

-- Assign access when a platform-auth account is created:
-- first account becomes the owner; an active invitation match assigns its role;
-- everyone else starts inactive until a manager activates them.
create or replace function public.playpause_on_auth_user_created()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pending record;
  has_owner boolean;
begin
  select exists (select 1 from public.app_users where is_owner) into has_owner;
  if not has_owner then
    insert into public.app_users (id, email, display_name, role, active, is_owner)
    values (new.id, lower(new.email), coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), 'management', true, true);
    return new;
  end if;
  select * into pending
    from public.user_invites
    where lower(email) = lower(new.email) and accepted_at is null and expires_at > now()
    order by created_at desc limit 1;
  if found then
    insert into public.app_users (id, email, display_name, role, active, is_owner)
    values (new.id, lower(new.email), coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), pending.role, true, false);
    update public.user_invites set accepted_at = now() where id = pending.id;
    return new;
  end if;
  insert into public.app_users (id, email, display_name, role, active, is_owner)
  values (new.id, lower(new.email), coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), 'kids_cashier', false, false);
  return new;
end;
$$;

create trigger playpause_on_auth_user_created
after insert on auth.users
for each row execute function public.playpause_on_auth_user_created();

-- Security-definer helpers used by realtime row policies (bypass RLS, so no
-- policy ever reads its own table recursively).
create or replace function public.pp_is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.app_users where id = auth.uid() and active);
$$;

create or replace function public.pp_has_any_role(roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.app_users
    where id = auth.uid() and active and role = any(roles)
  );
$$;

-- ───────────────────────── Kids Area ─────────────────────────

create table public.kids_daily_sequences (
  business_date date primary key,
  last_number integer not null default 0
);

create table public.kids_tickets (
  id uuid primary key,
  code bigint,
  business_date date,
  daily_number integer,
  invoice_number text,
  customer_id uuid,
  child_name text not null,
  child_age smallint,
  parent_name text,
  parent_phone text,
  siblings smallint not null default 0,
  sibling_names_json jsonb not null default '[]',
  supervisors smallint not null default 1,
  companion_count smallint,
  duration_minutes smallint not null,
  started_at timestamptz not null,
  expected_end_at timestamptz not null,
  expiration_notified_at timestamptz,
  checked_out_at timestamptz,
  status text not null default 'active' check (status in ('active','checked_out','cancelled','refunded')),
  base_minor bigint not null default 0,
  discount_minor bigint not null default 0,
  total_minor bigint not null default 0,
  paid_minor bigint not null default 0,
  currency char(3) not null,
  membership_id uuid,
  shift_id uuid not null,
  overtime_billed_intervals integer not null default 0,
  pricing_snapshot jsonb not null default '{}',
  receipt_snapshot_json jsonb,
  created_by uuid not null,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index kids_tickets_started_idx on public.kids_tickets (started_at desc);
create index kids_tickets_status_idx on public.kids_tickets (status, expected_end_at);

create table public.ticket_overtime_charges (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null,
  interval_number integer not null,
  amount_minor bigint not null,
  currency char(3) not null,
  grace_minutes smallint not null,
  snapshot_json jsonb not null default '{}',
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (ticket_id, interval_number)
);

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text,
  email text,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.membership_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  price_minor bigint not null,
  currency char(3) not null,
  validity_days smallint not null,
  discount_percent numeric not null,
  covered_children smallint not null default 1,
  usage_limit integer,
  active boolean not null default true,
  version integer not null default 1,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null,
  plan_id uuid not null,
  previous_membership_id uuid,
  starts_at timestamptz not null,
  expires_at timestamptz not null,
  status text not null default 'active' check (status in ('active','suspended','cancelled')),
  uses_count integer not null default 0,
  plan_snapshot jsonb not null default '{}',
  created_by uuid,
  created_at timestamptz not null default now()
);

create table public.membership_versions (
  membership_id uuid primary key,
  version integer not null default 1
);

-- ───────────────────────── Café ─────────────────────────

create table public.menu_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  name_ar text,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.menu_items (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null,
  name text not null,
  name_ar text,
  description text,
  price_minor bigint not null,
  currency char(3) not null,
  variants_json jsonb not null default '[]',
  addons_json jsonb not null default '[]',
  image_key text,
  active boolean not null default true,
  version integer not null default 1,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index menu_items_category_idx on public.menu_items (category_id);

create table public.cafe_tables (
  id integer generated always as identity primary key,
  label text not null unique,
  sort_order integer not null default 0,
  active boolean not null default true,
  version integer not null default 1,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.cafe_orders (
  id uuid primary key default gen_random_uuid(),
  station_label text,
  table_id integer,
  status text not null default 'open' check (status in ('open','sent','preparing','ready','served','paid','cancelled','refunded')),
  subtotal_minor bigint not null default 0,
  discount_minor bigint not null default 0,
  total_minor bigint not null default 0,
  paid_minor bigint not null default 0,
  currency char(3) not null,
  shift_id uuid not null,
  version integer not null default 1,
  created_by uuid not null,
  updated_by uuid,
  idempotency_key text,
  payment_method text,
  created_at timestamptz not null default now(),
  invoice_number text,
  settled_at timestamptz,
  receipt_snapshot_json jsonb
);
create index cafe_orders_status_idx on public.cafe_orders (status, created_at desc);

create table public.cafe_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  menu_item_id uuid not null,
  name_snapshot text not null,
  category_snapshot text not null,
  quantity integer not null,
  unit_minor bigint not null,
  line_minor bigint not null,
  modifiers_snapshot jsonb not null default '[]',
  notes text,
  recipe_snapshot_json jsonb,
  recipe_deducted_at timestamptz,
  created_at timestamptz not null default now()
);
create index cafe_order_items_order_idx on public.cafe_order_items (order_id);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  business_type text not null,
  business_id uuid not null,
  shift_id uuid,
  kind text not null check (kind in ('payment','refund')),
  amount_minor bigint not null,
  currency char(3) not null,
  method text not null check (method in ('cash','instapay','card','other')),
  idempotency_key text,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create index payments_shift_idx on public.payments (shift_id, created_at);

create table public.shifts (
  id uuid primary key default gen_random_uuid(),
  area text not null check (area in ('kids','cafe')),
  status text not null default 'open' check (status in ('open','closed')),
  currency char(3) not null,
  opened_by uuid not null,
  closed_by uuid,
  opening_float_minor bigint not null default 0,
  expected_minor bigint not null default 0,
  actual_minor bigint,
  variance_minor bigint,
  expected_instapay_minor bigint,
  actual_instapay_minor bigint,
  instapay_variance_minor bigint,
  opened_at timestamptz not null default now(),
  closed_at timestamptz
);
create index shifts_area_status_idx on public.shifts (area, status, opened_at desc);

create table public.cash_movements (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null,
  direction text not null check (direction in ('in','out')),
  amount_minor bigint not null,
  currency char(3) not null,
  reason text not null,
  idempotency_key text,
  created_by uuid not null,
  created_at timestamptz not null default now()
);

-- ───────────────────────── Inventory ─────────────────────────

create table public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  unit text not null,
  quantity numeric(12,3) not null default 0,
  reorder_level numeric(12,3),
  active boolean not null default true,
  version integer not null default 1,
  category text,
  sku text unique,
  supplier text,
  description text,
  cost_minor bigint,
  cost_currency char(3) default 'EGP',
  image_key text,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null,
  delta_milli bigint not null,
  before_milli bigint not null,
  after_milli bigint not null,
  reason text not null,
  idempotency_key text,
  created_by uuid not null,
  movement_type text not null,
  order_id uuid,
  created_at timestamptz not null default now()
);
create index inventory_movements_item_idx on public.inventory_movements (item_id, created_at desc);

create table public.inventory_recipes (
  id uuid primary key default gen_random_uuid(),
  menu_item_id uuid not null,
  version integer not null,
  waste_percent numeric not null default 0,
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (menu_item_id, version)
);

create table public.inventory_recipe_lines (
  id uuid primary key default gen_random_uuid(),
  recipe_id uuid not null,
  inventory_item_id uuid not null,
  amount numeric(12,3) not null,
  unit text not null,
  waste_percent numeric not null default 0
);

create table public.inventory_stocktakes (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'draft' check (status in ('draft','finalized')),
  notes text,
  version integer not null default 1,
  created_by uuid not null,
  finalized_by uuid,
  created_at timestamptz not null default now(),
  finalized_at timestamptz
);

create table public.inventory_stocktake_lines (
  id uuid primary key default gen_random_uuid(),
  stocktake_id uuid not null,
  inventory_item_id uuid not null,
  expected_milli bigint not null,
  expected_version integer not null,
  counted_milli bigint,
  reason text,
  unique (stocktake_id, inventory_item_id)
);

-- ───────────────────────── Messaging ─────────────────────────

create table public.team_messages (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('team','kids','cafe','direct')),
  body text not null,
  audience_json jsonb not null default '[]',
  sender_id uuid not null,
  recipient_id uuid,
  conversation_key text not null,
  idempotency_key text,
  created_at timestamptz not null default now()
);

create table public.team_message_reads (
  message_id uuid not null,
  user_id uuid not null,
  read_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

-- ───────────────────────── Imports, audit, sync ─────────────────────────

create table public.menu_imports (
  id uuid primary key default gen_random_uuid(),
  filename text not null,
  source_sha256 char(64) not null,
  status text not null default 'draft' check (status in ('draft','failed','applied','cancelled')),
  extracted_count integer not null default 0,
  summary_json jsonb not null default '{}',
  version integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  confirmed_by uuid,
  confirmed_at timestamptz
);

create table public.menu_import_items (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null,
  extracted_json jsonb not null default '{}',
  action text not null default 'review' check (action in ('add','update','deactivate','ignore','review')),
  match_menu_item_id uuid,
  confidence numeric not null default 0,
  warnings_json jsonb not null default '[]',
  version integer not null default 1,
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  action text not null,
  entity text not null,
  entity_id text not null,
  before_json jsonb,
  after_json jsonb,
  created_at timestamptz not null default now()
);

create table public.event_log (
  id uuid primary key default gen_random_uuid(),
  entity text not null,
  entity_id text not null,
  action text not null,
  payload_json jsonb not null default '{}',
  audience_json jsonb not null default '[]',
  audience_users_json jsonb not null default '[]',
  actor_id uuid,
  created_at timestamptz not null default now()
);

create table public.idempotency_records (
  idempotency_key text primary key,
  actor_id uuid not null,
  operation text not null,
  response_json jsonb not null,
  created_at timestamptz not null default now()
);

-- ───────────────────────── Grants ─────────────────────────

grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
grant select on public.app_users to authenticated;

-- ───────────────────────── Row level security ─────────────────────────
-- Server APIs verify roles in the handler and query through the privileged
-- connection; these policies gate the browser's realtime subscriptions only.

alter table public.app_state enable row level security;
alter table public.pricing_config enable row level security;
alter table public.app_users enable row level security;
alter table public.user_invites enable row level security;
alter table public.kids_daily_sequences enable row level security;
alter table public.kids_tickets enable row level security;
alter table public.ticket_overtime_charges enable row level security;
alter table public.customers enable row level security;
alter table public.membership_plans enable row level security;
alter table public.memberships enable row level security;
alter table public.membership_versions enable row level security;
alter table public.menu_categories enable row level security;
alter table public.menu_items enable row level security;
alter table public.cafe_tables enable row level security;
alter table public.cafe_orders enable row level security;
alter table public.cafe_order_items enable row level security;
alter table public.payments enable row level security;
alter table public.shifts enable row level security;
alter table public.cash_movements enable row level security;
alter table public.inventory_items enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.inventory_recipes enable row level security;
alter table public.inventory_recipe_lines enable row level security;
alter table public.inventory_stocktakes enable row level security;
alter table public.inventory_stocktake_lines enable row level security;
alter table public.team_messages enable row level security;
alter table public.team_message_reads enable row level security;
alter table public.menu_imports enable row level security;
alter table public.menu_import_items enable row level security;
alter table public.audit_log enable row level security;
alter table public.event_log enable row level security;
alter table public.idempotency_records enable row level security;

-- Management sees everything operational.
create policy pp_mgmt_read_all on public.kids_tickets for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.ticket_overtime_charges for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.kids_daily_sequences for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.customers for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.membership_plans for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.memberships for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.membership_versions for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.menu_categories for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.menu_items for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.cafe_tables for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.cafe_orders for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.cafe_order_items for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.payments for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.shifts for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.cash_movements for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.inventory_items for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.inventory_movements for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.inventory_recipes for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.inventory_recipe_lines for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.inventory_stocktakes for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.inventory_stocktake_lines for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.menu_imports for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.menu_import_items for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.audit_log for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.app_users for select to authenticated using (public.pp_has_any_role(array['management']));
create policy pp_mgmt_read_all on public.user_invites for select to authenticated using (public.pp_has_any_role(array['management']));

-- Area cashiers see their own area's data plus shared state.
create policy pp_kids_area_read on public.kids_tickets for select to authenticated using (public.pp_has_any_role(array['kids_cashier']));
create policy pp_kids_area_read on public.ticket_overtime_charges for select to authenticated using (public.pp_has_any_role(array['kids_cashier']));
create policy pp_kids_area_read on public.customers for select to authenticated using (public.pp_has_any_role(array['kids_cashier']));
create policy pp_kids_area_read on public.membership_plans for select to authenticated using (public.pp_has_any_role(array['kids_cashier']));
create policy pp_kids_area_read on public.memberships for select to authenticated using (public.pp_has_any_role(array['kids_cashier']));
create policy pp_kids_area_read on public.membership_versions for select to authenticated using (public.pp_has_any_role(array['kids_cashier']));
create policy pp_cafe_area_read on public.menu_categories for select to authenticated using (public.pp_has_any_role(array['cafe_cashier']));
create policy pp_cafe_area_read on public.menu_items for select to authenticated using (public.pp_has_any_role(array['cafe_cashier']));
create policy pp_cafe_area_read on public.cafe_tables for select to authenticated using (public.pp_has_any_role(array['cafe_cashier']));
create policy pp_cafe_area_read on public.cafe_orders for select to authenticated using (public.pp_has_any_role(array['cafe_cashier']));
create policy pp_cafe_area_read on public.cafe_order_items for select to authenticated using (public.pp_has_any_role(array['cafe_cashier']));
create policy pp_cafe_area_read on public.payments for select to authenticated using (public.pp_has_any_role(array['cafe_cashier']));

-- Shared operational state readable by every active staff member.
create policy pp_active_read on public.shifts for select to authenticated using (public.pp_is_active_user());
create policy pp_active_read on public.cash_movements for select to authenticated using (public.pp_is_active_user());
create policy pp_active_read on public.team_messages for select to authenticated using (public.pp_is_active_user());
create policy pp_active_read on public.team_message_reads for select to authenticated using (public.pp_is_active_user());
create policy pp_active_read on public.pricing_config for select to authenticated using (public.pp_is_active_user());
create policy pp_active_read on public.app_state for select to authenticated using (public.pp_is_active_user());

-- Full replica identity so realtime UPDATE payloads carry the previous row
-- (used for status-transition notices such as ticket expiration).
alter table public.kids_tickets replica identity full;
alter table public.cafe_orders replica identity full;

-- ───────────────────────── Realtime publication ─────────────────────────

alter publication supabase_realtime add table public.kids_tickets;
alter publication supabase_realtime add table public.ticket_overtime_charges;
alter publication supabase_realtime add table public.cafe_orders;
alter publication supabase_realtime add table public.cafe_order_items;
alter publication supabase_realtime add table public.cafe_tables;
alter publication supabase_realtime add table public.shifts;
alter publication supabase_realtime add table public.cash_movements;
alter publication supabase_realtime add table public.team_messages;
alter publication supabase_realtime add table public.menu_items;
alter publication supabase_realtime add table public.menu_categories;
alter publication supabase_realtime add table public.inventory_movements;
alter publication supabase_realtime add table public.memberships;
alter publication supabase_realtime add table public.customers;
alter publication supabase_realtime add table public.payments;

-- ───────────────────────── Configuration seed ─────────────────────────

insert into public.app_state (id) values (1) on conflict (id) do nothing;

insert into public.pricing_config
  (id, currency, timezone, interval_minutes, interval_rates, promotions,
   membership_enabled, membership_discount_percent, sibling_discount_percent,
   companion_free_count, companion_fee_minor, overtime_grace_minutes, overtime_half_hour_minor, version)
values
  (1, 'EGP', 'Africa/Cairo', 30,
   '[{"interval":1,"priceMinor":9000,"enabled":true},{"interval":2,"priceMinor":18000,"enabled":true}]'::jsonb,
   '[]'::jsonb, false, 0, 10, 1, 5000, 15, null, 1)
on conflict (id) do nothing;

-- Default 16 café tables (configurable by management afterwards).
insert into public.cafe_tables (label, sort_order, active)
select 'Table ' || n, n, true from generate_series(1, 16) as n
on conflict (label) do nothing;