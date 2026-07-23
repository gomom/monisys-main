
-- Sessions table to track user login/logout and idle time
CREATE TABLE public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  device_id text NOT NULL,
  company_id uuid REFERENCES public.companies(id) ON DELETE CASCADE,
  username text,
  email text,
  device_name text,
  ip_address text,
  login_time timestamptz NOT NULL DEFAULT now(),
  logout_time timestamptz,
  last_activity timestamptz DEFAULT now(),
  idle_time_seconds integer DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'idle', 'logged_out')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Index for common queries
CREATE INDEX idx_sessions_company ON public.sessions(company_id);
CREATE INDEX idx_sessions_device ON public.sessions(device_id);
CREATE INDEX idx_sessions_status ON public.sessions(status);

-- Enable RLS
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;

-- RLS: company members can view sessions
CREATE POLICY "Company members can view sessions"
  ON public.sessions FOR SELECT TO authenticated
  USING (company_id = get_user_company_id(auth.uid()));

-- RLS: admins/managers can update sessions (terminate)
CREATE POLICY "Admins can update sessions"
  ON public.sessions FOR UPDATE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND (has_role(auth.uid(), 'admin') OR has_role(auth.uid(), 'manager')));

-- RLS: admins can delete sessions  
CREATE POLICY "Admins can delete sessions"
  ON public.sessions FOR DELETE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'));

-- Allow admins to delete screenshots
CREATE POLICY "Admins can delete screenshots"
  ON public.screenshots FOR DELETE TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'));

-- Storage: allow admins to delete screenshot files
CREATE POLICY "Admins can delete screenshot files"
  ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'screenshots' AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.user_id = auth.uid() AND p.company_id IS NOT NULL
    AND public.has_role(auth.uid(), 'admin')
  ));
