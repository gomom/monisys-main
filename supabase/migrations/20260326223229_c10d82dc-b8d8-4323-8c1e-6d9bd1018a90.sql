
-- Invitations table
CREATE TABLE public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role app_role NOT NULL DEFAULT 'viewer',
  status text NOT NULL DEFAULT 'pending',
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  UNIQUE (email, company_id)
);

ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

-- Admins/managers in the same company can view and create invitations
CREATE POLICY "Admins can manage invitations" ON public.invitations
FOR ALL TO authenticated
USING (
  company_id IN (
    SELECT p.company_id FROM profiles p WHERE p.user_id = auth.uid()
  )
  AND (has_role(auth.uid(), 'admin') OR has_role(auth.uid(), 'manager'))
)
WITH CHECK (
  company_id IN (
    SELECT p.company_id FROM profiles p WHERE p.user_id = auth.uid()
  )
  AND (has_role(auth.uid(), 'admin') OR has_role(auth.uid(), 'manager'))
);

-- Update handle_new_user to check for pending invitations
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _invite RECORD;
BEGIN
  -- Check for pending invitation
  SELECT * INTO _invite FROM public.invitations
  WHERE email = NEW.email AND status = 'pending'
  LIMIT 1;

  IF _invite IS NOT NULL THEN
    -- User was invited: assign company and role
    INSERT INTO public.profiles (user_id, email, username, company_id)
    VALUES (NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1), _invite.company_id);

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, _invite.role);

    UPDATE public.invitations
    SET status = 'accepted', accepted_at = now()
    WHERE id = _invite.id;
  ELSE
    -- No invitation: default flow
    INSERT INTO public.profiles (user_id, email, username)
    VALUES (NEW.id, NEW.email, SPLIT_PART(NEW.email, '@', 1));

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'viewer');
  END IF;

  RETURN NEW;
END;
$$;
