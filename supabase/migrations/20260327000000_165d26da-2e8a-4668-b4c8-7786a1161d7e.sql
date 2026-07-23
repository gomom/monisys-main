
-- Allow admins/managers to update devices
CREATE POLICY "Admins can update devices"
ON public.devices
FOR UPDATE
TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role) OR has_role(auth.uid(), 'manager'::app_role));

-- Allow admins to delete devices
CREATE POLICY "Admins can delete devices"
ON public.devices
FOR DELETE
TO authenticated
USING (has_role(auth.uid(), 'admin'::app_role));
