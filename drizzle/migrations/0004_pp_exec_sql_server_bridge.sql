CREATE OR REPLACE FUNCTION public.pp_exec_sql(query text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  q text := regexp_replace(btrim(query), ';\s*$', '');
  lowered text := lower(q);
  result jsonb := '[]'::jsonb;
  rec record;
BEGIN
  IF lowered ~ '^\s*(select|with|values|table)\M' OR lowered ~ '\mreturning\M' THEN
    FOR rec IN EXECUTE q LOOP
      result := result || jsonb_build_array(to_jsonb(rec));
    END LOOP;
  ELSE
    EXECUTE q;
  END IF;
  RETURN result;
END;
$fn$;

REVOKE ALL ON FUNCTION public.pp_exec_sql(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.pp_exec_sql(text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pp_exec_sql(text) TO service_role;