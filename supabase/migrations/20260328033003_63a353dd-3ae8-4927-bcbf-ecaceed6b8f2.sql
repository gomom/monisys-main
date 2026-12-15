
-- Allow admins to update any profile in their company (for status changes)
CREATE POLICY "Admins can update company profiles"
  ON public.profiles FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));

-- Allow admins to delete profiles in their company
CREATE POLICY "Admins can delete company profiles"
  ON public.profiles FOR DELETE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));

-- Allow admins to update/delete pending users (no company yet)
CREATE POLICY "Admins can update pending profiles"
  ON public.profiles FOR UPDATE TO authenticated
  USING (company_id IS NULL AND has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "Admins can delete pending profiles"
  ON public.profiles FOR DELETE TO authenticated
  USING (company_id IS NULL AND has_role(auth.uid(), 'admin'::app_role));
