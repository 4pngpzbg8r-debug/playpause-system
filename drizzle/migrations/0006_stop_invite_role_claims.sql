CREATE OR REPLACE FUNCTION public.playpause_on_auth_user_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  has_owner boolean;
  assigned_role text;
  is_active boolean;
  owner_flag boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM public.app_users WHERE is_owner) INTO has_owner;
  IF NOT has_owner THEN
    assigned_role := 'management';
    is_active := true;
    owner_flag := true;
  ELSE
    assigned_role := 'kids_cashier';
    is_active := false;
    owner_flag := false;
  END IF;

  INSERT INTO public.app_users (id, email, display_name, role, active, is_owner)
  VALUES (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    assigned_role,
    is_active,
    owner_flag
  )
  ON CONFLICT (id) DO UPDATE
    SET display_name = excluded.display_name, updated_at = now();

  INSERT INTO public.user_roles (user_id, role)
  VALUES (new.id, assigned_role::public.pp_role)
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN new;
END;
$$;