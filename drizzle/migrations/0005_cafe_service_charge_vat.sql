-- Café charges are disabled by default; both their settings and applied
-- amounts are snapshotted on each order so later changes do not rewrite history.
alter table public.pricing_config
  add column cafe_service_enabled boolean not null default false,
  add column cafe_service_percent numeric(5,2) not null default 12,
  add column cafe_vat_enabled boolean not null default false,
  add column cafe_vat_percent numeric(5,2) not null default 14,
  add column cafe_charges_version integer not null default 1;

alter table public.cafe_orders
  add column service_charge_enabled boolean not null default false,
  add column service_charge_percent numeric(5,2) not null default 0,
  add column service_charge_minor bigint not null default 0,
  add column vat_enabled boolean not null default false,
  add column vat_percent numeric(5,2) not null default 0,
  add column vat_minor bigint not null default 0;
