DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
REVOKE INSERT ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
DO $$
DECLARE column_list text;
BEGIN
  SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO column_list
  FROM pg_attribute WHERE attrelid = 'public.profiles'::regclass AND attnum > 0 AND NOT attisdropped;
  EXECUTE format('REVOKE INSERT (%s) ON TABLE public.profiles FROM PUBLIC, anon, authenticated', column_list);
END $$;
GRANT INSERT ON TABLE public.profiles TO service_role;