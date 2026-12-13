CREATE OR REPLACE FUNCTION public.sync_profile_email()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_email TEXT := auth.jwt() ->> 'email';
BEGIN
  IF v_user_id IS NULL OR v_email IS NULL OR BTRIM(v_email) = '' THEN
    RAISE EXCEPTION 'Authenticated email is required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.profiles
  SET email = v_email
  WHERE user_id = v_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_profile_email() FROM PUBLIC, anonymous;
GRANT EXECUTE ON FUNCTION public.sync_profile_email() TO authenticated;
