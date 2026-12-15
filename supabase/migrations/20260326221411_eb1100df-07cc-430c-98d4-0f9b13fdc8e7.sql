
-- Allow admins to create companies
CREATE POLICY "Admins can create companies" ON public.companies FOR INSERT TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

-- Allow admins to view all companies for admin panel
CREATE POLICY "Admins can view all companies" ON public.companies FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
