-- Device pre-registration: lets an admin create a device row ahead of the agent's
-- first check-in (Devices page "Add Device" button) so expected hardware can be
-- tracked before it ever connects, distinct from devices that just show up on
-- their own the first time an agent posts to agent-ingest.
ALTER TABLE public.devices
  ADD COLUMN registration_source TEXT NOT NULL DEFAULT 'auto' CHECK (registration_source IN ('manual', 'auto')),
  ADD COLUMN registered_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN registered_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Admins (any company) and managers (their own company) can pre-register a device.
-- Mirrors the existing "Admins can update devices" / "Admins can delete devices" policies.
CREATE POLICY "Admins can insert devices"
  ON public.devices FOR INSERT
  TO authenticated
  WITH CHECK (
    has_role(auth.uid(), 'admin'::app_role)
    OR (
      company_id = get_user_company_id(auth.uid())
      AND has_role(auth.uid(), 'manager'::app_role)
    )
  );

-- RLS policies alone are not enough — Postgres also requires the base table-level
-- GRANT, which `authenticated` never had for anything but SELECT on this table (the
-- same class of bug documented for service_role in 20260722180000_grant_service_role_all.sql).
-- Without this, the INSERT policy above — and the pre-existing UPDATE/DELETE policies
-- ("Admins can update devices", "Admins can delete devices") — silently fail with
-- "permission denied for table devices" for every authenticated user, admins included.
GRANT INSERT, UPDATE, DELETE ON public.devices TO authenticated;
