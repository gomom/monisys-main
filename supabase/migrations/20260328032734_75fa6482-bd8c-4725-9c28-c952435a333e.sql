
-- Add status column to profiles for approval workflow
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';

-- Update existing profiles to approved so current users aren't locked out
UPDATE public.profiles SET status = 'approved' WHERE status = 'pending';

-- Update the handle_new_user function to set status based on invitation
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _invite RECORD;
BEGIN
  SELECT * INTO _invite FROM public.invitations
  WHERE email = NEW.email AND status = 'pending'
  LIMIT 1;

  IF _invite IS NOT NULL THEN
    INSERT INTO public.profiles (user_id, email, username, company_id, status)
    VALUES (NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1), _invite.company_id, 'approved');

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, _invite.role);

    UPDATE public.invitations
    SET status = 'accepted', accepted_at = now()
    WHERE id = _invite.id;
  ELSE
    INSERT INTO public.profiles (user_id, email, username, status)
    VALUES (NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1), 'pending');

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'viewer');
  END IF;

  RETURN NEW;
END;
$function$;
