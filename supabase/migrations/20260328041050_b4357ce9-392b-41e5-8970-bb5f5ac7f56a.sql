
DROP POLICY "Admins can update devices" ON public.devices;
CREATE POLICY "Admins can update devices"
  ON public.devices
  FOR UPDATE
  TO authenticated
  USING (
    has_role(auth.uid(), 'admin'::app_role)
    OR (
      company_id = get_user_company_id(auth.uid())
      AND has_role(auth.uid(), 'manager'::app_role)
    )
  )
  WITH CHECK (
    has_role(auth.uid(), 'admin'::app_role)
    OR (
      company_id = get_user_company_id(auth.uid())
      AND has_role(auth.uid(), 'manager'::app_role)
    )
  );

DROP POLICY "Admins can delete devices" ON public.devices;
CREATE POLICY "Admins can delete devices"
  ON public.devices
  FOR DELETE
  TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role));
