
-- 1. Update has_role() to require company_id match
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = _user_id
      AND ur.role = _role
      AND ur.company_id IS NOT NULL
      AND ur.company_id = public.get_user_company_id(_user_id)
  )
$$;

-- 2. Tighten user_roles RLS: disallow NULL company_id inserts
DROP POLICY IF EXISTS "Admins can manage roles" ON public.user_roles;

CREATE POLICY "Admins can view roles" ON public.user_roles
FOR SELECT TO authenticated
USING (
  user_id = auth.uid()
  OR (public.has_role(auth.uid(), 'admin') AND company_id = public.get_user_company_id(auth.uid()))
);

CREATE POLICY "Admins can insert roles" ON public.user_roles
FOR INSERT TO authenticated
WITH CHECK (
  public.has_role(auth.uid(), 'admin')
  AND company_id IS NOT NULL
  AND company_id = public.get_user_company_id(auth.uid())
);

CREATE POLICY "Admins can update roles" ON public.user_roles
FOR UPDATE TO authenticated
USING (
  public.has_role(auth.uid(), 'admin')
  AND company_id = public.get_user_company_id(auth.uid())
)
WITH CHECK (
  company_id IS NOT NULL
  AND company_id = public.get_user_company_id(auth.uid())
);

CREATE POLICY "Admins can delete roles" ON public.user_roles
FOR DELETE TO authenticated
USING (
  public.has_role(auth.uid(), 'admin')
  AND (company_id = public.get_user_company_id(auth.uid()) OR company_id IS NULL)
);

-- 3. Update setup_company to set company_id on the admin role
CREATE OR REPLACE FUNCTION public.setup_company(_user_id uuid, _company_name text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _company_id uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM profiles WHERE user_id = _user_id AND company_id IS NOT NULL) THEN
    RAISE EXCEPTION 'User already belongs to a company';
  END IF;

  INSERT INTO companies (name) VALUES (_company_name) RETURNING id INTO _company_id;
  UPDATE profiles SET company_id = _company_id WHERE user_id = _user_id;

  DELETE FROM user_roles WHERE user_id = _user_id;
  INSERT INTO user_roles (user_id, role, company_id) VALUES (_user_id, 'admin', _company_id);

  RETURN _company_id;
END;
$$;

-- 4. Update handle_new_user to set company_id on invited user roles
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _invite RECORD;
BEGIN
  SELECT * INTO _invite FROM public.invitations
  WHERE email = NEW.email AND status = 'pending'
  LIMIT 1;

  IF _invite IS NOT NULL THEN
    INSERT INTO public.profiles (user_id, email, username, company_id, status)
    VALUES (NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1), _invite.company_id, 'approved');

    INSERT INTO public.user_roles (user_id, role, company_id)
    VALUES (NEW.id, _invite.role, _invite.company_id);

    UPDATE public.invitations
    SET status = 'accepted', accepted_at = now()
    WHERE id = _invite.id;
  ELSE
    INSERT INTO public.profiles (user_id, email, username, status)
    VALUES (NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1), 'pending');

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'viewer');
  END IF;

  RETURN NEW;
END;
$$;
