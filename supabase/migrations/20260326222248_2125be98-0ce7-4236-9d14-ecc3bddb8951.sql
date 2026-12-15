
CREATE OR REPLACE FUNCTION public.setup_company(_user_id uuid, _company_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _company_id uuid;
BEGIN
  -- Only allow if user has no company yet
  IF EXISTS (SELECT 1 FROM profiles WHERE user_id = _user_id AND company_id IS NOT NULL) THEN
    RAISE EXCEPTION 'User already belongs to a company';
  END IF;

  -- Create company
  INSERT INTO companies (name) VALUES (_company_name) RETURNING id INTO _company_id;

  -- Assign company to user profile
  UPDATE profiles SET company_id = _company_id WHERE user_id = _user_id;

  -- Promote user to admin (remove viewer, add admin)
  DELETE FROM user_roles WHERE user_id = _user_id;
  INSERT INTO user_roles (user_id, role) VALUES (_user_id, 'admin');

  RETURN _company_id;
END;
$$;
