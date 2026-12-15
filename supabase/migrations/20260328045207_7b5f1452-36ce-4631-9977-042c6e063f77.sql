-- Allow admins to view ALL devices (not just their company's)
DROP POLICY IF EXISTS "Company members can view devices" ON public.devices;

CREATE POLICY "Company members can view devices"
  ON public.devices FOR SELECT
  TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR company_id = get_user_company_id(auth.uid())
  );
