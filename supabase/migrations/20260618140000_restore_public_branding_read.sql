-- Login and public shell pages need branding before a user session exists.
-- Keep writes admin-only; restore read-only access for the anon role.
GRANT SELECT ON public.branding TO anon;

DROP POLICY IF EXISTS "Public can read branding" ON public.branding;
CREATE POLICY "Public can read branding"
  ON public.branding FOR SELECT
  TO anon
  USING (true);
