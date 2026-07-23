-- Create a security definer function to get the user's company_id without triggering RLS
CREATE OR REPLACE FUNCTION public.get_user_company_id(_user_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT company_id FROM public.profiles WHERE user_id = _user_id LIMIT 1
$$;

-- Drop the recursive profiles SELECT policy
DROP POLICY IF EXISTS "Users can view company profiles" ON public.profiles;

-- Recreate without self-reference
CREATE POLICY "Users can view company profiles"
ON public.profiles
FOR SELECT
TO authenticated
USING (
  user_id = auth.uid()
  OR company_id = public.get_user_company_id(auth.uid())
);

-- Fix devices SELECT policy
DROP POLICY IF EXISTS "Company members can view devices" ON public.devices;
CREATE POLICY "Company members can view devices"
ON public.devices
FOR SELECT
TO authenticated
USING (company_id = public.get_user_company_id(auth.uid()));

-- Fix alerts SELECT policy
DROP POLICY IF EXISTS "Company members can view alerts" ON public.alerts;
CREATE POLICY "Company members can view alerts"
ON public.alerts
FOR SELECT
TO authenticated
USING (company_id = public.get_user_company_id(auth.uid()));

-- Fix alerts UPDATE policy
DROP POLICY IF EXISTS "Admins can update alerts" ON public.alerts;
CREATE POLICY "Admins can update alerts"
ON public.alerts
FOR UPDATE
TO authenticated
USING (
  company_id = public.get_user_company_id(auth.uid())
  AND (has_role(auth.uid(), 'admin') OR has_role(auth.uid(), 'manager'))
);

-- Fix devices UPDATE policy
DROP POLICY IF EXISTS "Admins can update devices" ON public.devices;
CREATE POLICY "Admins can update devices"
ON public.devices
FOR UPDATE
TO authenticated
USING (
  company_id = public.get_user_company_id(auth.uid())
  AND (has_role(auth.uid(), 'admin') OR has_role(auth.uid(), 'manager'))
);

-- Fix devices DELETE policy
DROP POLICY IF EXISTS "Admins can delete devices" ON public.devices;
CREATE POLICY "Admins can delete devices"
ON public.devices
FOR DELETE
TO authenticated
USING (
  company_id = public.get_user_company_id(auth.uid())
  AND has_role(auth.uid(), 'admin')
);

-- Fix events SELECT policy
DROP POLICY IF EXISTS "Company members can view events" ON public.events;
CREATE POLICY "Company members can view events"
ON public.events
FOR SELECT
TO authenticated
USING (company_id = public.get_user_company_id(auth.uid()));

-- Fix screenshots SELECT policy
DROP POLICY IF EXISTS "Company members can view screenshots" ON public.screenshots;
CREATE POLICY "Company members can view screenshots"
ON public.screenshots
FOR SELECT
TO authenticated
USING (company_id = public.get_user_company_id(auth.uid()));

-- Fix settings SELECT policy
DROP POLICY IF EXISTS "Company members can view settings" ON public.settings;
CREATE POLICY "Company members can view settings"
ON public.settings
FOR SELECT
TO authenticated
USING (company_id = public.get_user_company_id(auth.uid()));

-- Fix settings ALL policy for admins
DROP POLICY IF EXISTS "Admins can manage settings" ON public.settings;
CREATE POLICY "Admins can manage settings"
ON public.settings
FOR ALL
TO authenticated
USING (
  company_id = public.get_user_company_id(auth.uid())
  AND has_role(auth.uid(), 'admin')
);

-- Fix invitations policy
DROP POLICY IF EXISTS "Admins can manage invitations" ON public.invitations;
CREATE POLICY "Admins can manage invitations"
ON public.invitations
FOR ALL
TO authenticated
USING (
  company_id = public.get_user_company_id(auth.uid())
  AND (has_role(auth.uid(), 'admin') OR has_role(auth.uid(), 'manager'))
)
WITH CHECK (
  company_id = public.get_user_company_id(auth.uid())
  AND (has_role(auth.uid(), 'admin') OR has_role(auth.uid(), 'manager'))
);