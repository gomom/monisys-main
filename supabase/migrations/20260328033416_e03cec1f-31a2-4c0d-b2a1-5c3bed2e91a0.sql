
-- Add company_id and department_id to user_roles for scoped assignments
ALTER TABLE public.user_roles 
  ADD COLUMN company_id uuid REFERENCES public.companies(id) ON DELETE CASCADE,
  ADD COLUMN department_id uuid REFERENCES public.departments(id) ON DELETE CASCADE;

-- Drop old unique constraint and add new one that includes scope
ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_user_id_role_key;
ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_user_id_role_scope_key 
  UNIQUE (user_id, role, company_id, department_id);

-- Create a helper function to get user's scoped department ids
CREATE OR REPLACE FUNCTION public.get_user_department_ids(_user_id uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
  SELECT DISTINCT department_id 
  FROM public.user_roles 
  WHERE user_id = _user_id AND department_id IS NOT NULL
$$;

-- Create a helper function to check if user has company-level or department-level access
CREATE OR REPLACE FUNCTION public.has_scoped_access(_user_id uuid, _company_id uuid, _department text DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = _user_id
    AND (
      -- Admin always has access
      ur.role = 'admin'
      -- Company-level assignment (no department specified)
      OR (ur.company_id = _company_id AND ur.department_id IS NULL)
      -- Department-level assignment
      OR (ur.company_id = _company_id AND ur.department_id IN (
        SELECT d.id FROM public.departments d WHERE d.name = _department AND d.company_id = _company_id
      ))
    )
  )
$$;
