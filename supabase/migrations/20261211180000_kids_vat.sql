ALTER TABLE public.pricing_config
  ADD COLUMN IF NOT EXISTS kids_vat_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS kids_vat_percent numeric(5,2) NOT NULL DEFAULT 14;
