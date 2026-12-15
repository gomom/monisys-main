
-- Create USB events table
CREATE TABLE public.usb_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL,
  username text,
  company_id uuid REFERENCES public.companies(id),
  usb_device_name text,
  usb_device_type text DEFAULT 'unknown',
  vendor_id text,
  product_id text,
  serial_number text,
  action text NOT NULL DEFAULT 'connected',
  status text NOT NULL DEFAULT 'active',
  ts bigint NOT NULL,
  duration_seconds integer DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.usb_events ENABLE ROW LEVEL SECURITY;

-- RLS policies
CREATE POLICY "Company members can view usb_events"
  ON public.usb_events FOR SELECT TO authenticated
  USING (company_id = get_user_company_id(auth.uid()));

CREATE POLICY "Admins can delete usb_events"
  ON public.usb_events FOR DELETE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'));

-- Enable realtime
ALTER PUBLICATION supabase_realtime ADD TABLE public.usb_events;

-- Create USB blocked devices table for admin controls
CREATE TABLE public.usb_blocked_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  vendor_id text,
  product_id text,
  serial_number text,
  usb_device_name text,
  reason text,
  blocked_by uuid,
  status text NOT NULL DEFAULT 'blocked',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.usb_blocked_devices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Company members can view usb_blocked_devices"
  ON public.usb_blocked_devices FOR SELECT TO authenticated
  USING (company_id = get_user_company_id(auth.uid()));

CREATE POLICY "Admins can manage usb_blocked_devices"
  ON public.usb_blocked_devices FOR ALL TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'))
  WITH CHECK (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'));
