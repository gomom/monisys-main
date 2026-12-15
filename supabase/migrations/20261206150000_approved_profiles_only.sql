-- Only approved people have access. See tasks/multi-company.md.
-- A suspended, denied or pending person keeps their sign-in and their user_roles rows. Before, the
-- helpers below ignored profiles.status, so such a person could still read and change their
-- company through the API (the console only hid the pages). Nearly every policy and function goes
-- through these helpers, so the check belongs here: anything but 'approved' gives no company, no
-- role and no operator rights. has_any_role() already checked.
-- Forward-only, safe to re-run. No change to the edge functions: they already check the status.

-- The caller's company, for approved people only. Every "company_id = get_user_company_id(...)"
-- policy fails closed on NULL.
CREATE OR REPLACE FUNCTION public.get_user_company_id(_user_id uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT company_id FROM public.profiles WHERE user_id = _user_id AND status = 'approved' LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.profiles p ON p.user_id = ur.user_id
    WHERE ur.user_id = _user_id
      AND ur.role = _role
      AND p.status = 'approved'
      AND ur.company_id = p.company_id   -- a role without a company never counts
  )
$$;

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.platform_admins a
    JOIN public.profiles p ON p.user_id = a.user_id
    WHERE a.user_id = auth.uid() AND p.status = 'approved'
  )
$$;

-- No policy uses the next two, but signed-in people can call them.
CREATE OR REPLACE FUNCTION public.has_scoped_access(_user_id uuid, _company_id uuid, _department text DEFAULT NULL::text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    JOIN public.profiles p ON p.user_id = ur.user_id
    WHERE ur.user_id = _user_id
      AND p.status = 'approved'
      AND p.company_id = _company_id
      AND ur.company_id = p.company_id
      AND (
        ur.role = 'admin'
        OR ur.department_id IS NULL
        OR ur.department_id IN (SELECT d.id FROM public.departments d WHERE d.name = _department AND d.company_id = _company_id)
      )
  )
$$;

CREATE OR REPLACE FUNCTION public.get_user_department_ids(_user_id uuid)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT DISTINCT ur.department_id
  FROM public.user_roles ur
  JOIN public.profiles p ON p.user_id = ur.user_id
  WHERE ur.user_id = _user_id AND ur.department_id IS NOT NULL AND p.status = 'approved'
$$;

-- The two policies that read profiles themselves instead of using the helpers.
DROP POLICY IF EXISTS "Users can view own company" ON public.companies;
CREATE POLICY "Users can view own company" ON public.companies
  FOR SELECT TO authenticated USING (id = public.get_user_company_id(auth.uid()));

-- People still read their own profile (the console shows why they have no access) but only an
-- approved person edits it. Status, company and email stay guarded by guard_profile_privileged_columns,
-- which already refuses them on your own profile, whoever you are.
DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile" ON public.profiles
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND status = 'approved')
  WITH CHECK (user_id = auth.uid() AND status = 'approved');

NOTIFY pgrst, 'reload schema';
