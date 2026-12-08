-- Some managed runtimes provide sandbox_exec; standard Supabase projects do
-- not. Keep the grants where that role exists without blocking other hosts.
DO $migration$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sandbox_exec') THEN
    EXECUTE 'GRANT ALL ON ALL TABLES IN SCHEMA public TO sandbox_exec';
    EXECUTE 'GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO sandbox_exec';
    EXECUTE 'GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO sandbox_exec';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO sandbox_exec';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO sandbox_exec';
  END IF;
END
$migration$;