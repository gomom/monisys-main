
-- ============================================================
-- FIX: Scope all admin RLS policies to caller's own company
-- ============================================================

-- 1. DEVICES: scope admin DELETE, UPDATE, SELECT
DROP POLICY IF EXISTS "Admins can delete devices" ON devices;
CREATE POLICY "Admins can delete devices" ON devices FOR DELETE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));

DROP POLICY IF EXISTS "Admins can update devices" ON devices;
CREATE POLICY "Admins can update devices" ON devices FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role)))
  WITH CHECK (company_id = get_user_company_id(auth.uid()) AND (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role)));

DROP POLICY IF EXISTS "Company members can view devices" ON devices;
CREATE POLICY "Company members can view devices" ON devices FOR SELECT TO authenticated
  USING (company_id = get_user_company_id(auth.uid()));

-- 2. USER_ROLES: scope admin policy to same-company users
DROP POLICY IF EXISTS "Admins can manage roles" ON user_roles;
CREATE POLICY "Admins can manage roles" ON user_roles FOR ALL TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    AND (
      company_id = get_user_company_id(auth.uid())
      OR company_id IS NULL
    )
  )
  WITH CHECK (
    has_role(auth.uid(), 'admin'::app_role)
    AND (
      company_id = get_user_company_id(auth.uid())
      OR company_id IS NULL
    )
  );

-- 3. DEPARTMENTS: scope admin policy
DROP POLICY IF EXISTS "Admins can manage departments" ON departments;
CREATE POLICY "Admins can manage departments" ON departments FOR ALL TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));

-- 4. LICENSES: scope admin policy
DROP POLICY IF EXISTS "Admins can manage licenses" ON licenses;
CREATE POLICY "Admins can manage licenses" ON licenses FOR ALL TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));

-- 5. COMPANIES: scope admin policies to own company
DROP POLICY IF EXISTS "Admins can create companies" ON companies;
DROP POLICY IF EXISTS "Admins can update companies" ON companies;
DROP POLICY IF EXISTS "Admins can view all companies" ON companies;

CREATE POLICY "Admins can update own company" ON companies FOR UPDATE TO authenticated
  USING (id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins can view own company" ON companies FOR SELECT TO authenticated
  USING (id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));

-- Keep INSERT for setup_company function (it uses SECURITY DEFINER)
CREATE POLICY "Admins can create companies" ON companies FOR INSERT TO authenticated
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- 6. BRANDING: no company_id column, but only one branding row exists globally
-- Keep as-is since branding is a singleton config table (no multi-tenant risk with single row)
-- If branding becomes per-company in the future, add company_id column and scope it
