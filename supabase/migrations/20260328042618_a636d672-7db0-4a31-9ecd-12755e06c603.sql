-- Drop the existing restrictive update policy
DROP POLICY "Admins can update devices" ON public.devices;

-- Recreate: admins can update any device, managers can update their company's devices
CREATE POLICY "Admins can update devices"
ON public.devices FOR UPDATE
TO authenticated
USING (
  has_role(auth.uid(), 'admin'::app_role)
  OR (company_id IS NOT NULL AND company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'manager'::app_role))
)
WITH CHECK (
  has_role(auth.uid(), 'admin'::app_role)
  OR (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'manager'::app_role))
);