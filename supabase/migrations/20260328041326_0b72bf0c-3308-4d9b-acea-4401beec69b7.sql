
CREATE TABLE public.branding (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_name text NOT NULL DEFAULT 'Monitoring System',
  logo_url text,
  primary_color text NOT NULL DEFAULT '217 91% 60%',
  secondary_color text NOT NULL DEFAULT '210 40% 96%',
  accent_color text NOT NULL DEFAULT '210 40% 96%',
  destructive_color text NOT NULL DEFAULT '0 84% 60%',
  success_color text NOT NULL DEFAULT '142 76% 36%',
  warning_color text NOT NULL DEFAULT '38 92% 50%',
  background_light text NOT NULL DEFAULT '220 16% 96%',
  background_dark text NOT NULL DEFAULT '224 71% 4%',
  sidebar_background_light text NOT NULL DEFAULT '222 47% 11%',
  sidebar_background_dark text NOT NULL DEFAULT '224 71% 3%',
  card_light text NOT NULL DEFAULT '0 0% 100%',
  card_dark text NOT NULL DEFAULT '222 47% 8%',
  foreground_light text NOT NULL DEFAULT '222 47% 11%',
  foreground_dark text NOT NULL DEFAULT '213 31% 91%',
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.branding ENABLE ROW LEVEL SECURITY;

-- Everyone authenticated can read branding
CREATE POLICY "Anyone can read branding"
  ON public.branding FOR SELECT
  TO authenticated
  USING (true);

-- Only admins can manage branding
CREATE POLICY "Admins can manage branding"
  ON public.branding FOR ALL
  TO authenticated
  USING (has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (has_role(auth.uid(), 'admin'::app_role));

-- Also allow anon read for login page branding
CREATE POLICY "Public can read branding"
  ON public.branding FOR SELECT
  TO anon
  USING (true);

-- Insert default row
INSERT INTO public.branding (id) VALUES (gen_random_uuid());
