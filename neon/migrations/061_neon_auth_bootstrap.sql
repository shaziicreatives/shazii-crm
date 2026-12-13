-- Neon Auth bootstrap: create one personal CRM account for the signed-in user.
CREATE OR REPLACE FUNCTION public.bootstrap_account(p_full_name TEXT DEFAULT NULL)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_account_id UUID;
  v_email TEXT := COALESCE(auth.jwt() ->> 'email', '');
  v_name TEXT := COALESCE(NULLIF(BTRIM(p_full_name), ''), NULLIF(auth.jwt() ->> 'name', ''), 'My account');
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT account_id INTO v_account_id
  FROM public.profiles
  WHERE user_id = v_user_id;

  IF v_account_id IS NOT NULL THEN
    RETURN v_account_id;
  END IF;

  INSERT INTO public.accounts (name, owner_user_id)
  VALUES (v_name, v_user_id)
  RETURNING id INTO v_account_id;

  INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
  VALUES (v_user_id, v_name, v_email, v_account_id, 'owner');

  RETURN v_account_id;
END;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_account(TEXT) FROM PUBLIC, anonymous;
GRANT EXECUTE ON FUNCTION public.bootstrap_account(TEXT) TO authenticated;
