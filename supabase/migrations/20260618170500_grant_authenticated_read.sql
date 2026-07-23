-- Ensure the `authenticated` role can read tables used by the frontend
GRANT SELECT ON public.user_roles TO authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT SELECT ON public.branding TO authenticated;
