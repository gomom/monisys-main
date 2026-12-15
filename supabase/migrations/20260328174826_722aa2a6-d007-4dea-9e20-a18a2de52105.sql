-- Replace broad SELECT with admin-only policy
DROP POLICY IF EXISTS "Users can read own company license" ON public.licenses;

CREATE POLICY "Admins can read company license" ON public.licenses
FOR SELECT TO authenticated
USING (
  company_id = public.get_user_company_id(auth.uid())
  AND public.has_role(auth.uid(), 'admin'::app_role)
);