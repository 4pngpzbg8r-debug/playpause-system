ALTER TABLE public.cafe_orders
  ADD COLUMN service_charge_rate_bps integer NOT NULL DEFAULT 0
    CHECK (service_charge_rate_bps BETWEEN 0 AND 10000),
  ADD COLUMN service_charge_minor bigint NOT NULL DEFAULT 0
    CHECK (service_charge_minor >= 0),
  ADD COLUMN vat_rate_bps integer NOT NULL DEFAULT 0
    CHECK (vat_rate_bps BETWEEN 0 AND 10000),
  ADD COLUMN vat_minor bigint NOT NULL DEFAULT 0
    CHECK (vat_minor >= 0);

CREATE TABLE public.cafe_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  service_charge_enabled boolean NOT NULL DEFAULT false,
  service_charge_rate_bps integer NOT NULL DEFAULT 0
    CHECK (service_charge_rate_bps BETWEEN 0 AND 10000),
  vat_enabled boolean NOT NULL DEFAULT false,
  vat_rate_bps integer NOT NULL DEFAULT 0
    CHECK (vat_rate_bps BETWEEN 0 AND 10000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.cafe_settings (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.cafe_settings ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.cafe_settings TO authenticated;
GRANT ALL ON public.cafe_settings TO postgres, sandbox_exec, service_role;

CREATE POLICY pp_cafe_settings_read
  ON public.cafe_settings
  FOR SELECT
  TO authenticated
  USING (public.pp_has_any_role(array['management', 'cafe_cashier']));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'cafe_settings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.cafe_settings;
  END IF;
END
$$;
