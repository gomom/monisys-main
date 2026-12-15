
-- Allow admins to see pending profiles (no company assigned yet)
DROP POLICY IF EXISTS "Users can view company profiles" ON profiles;

CREATE POLICY "Users can view company profiles" ON profiles FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR company_id = get_user_company_id(auth.uid())
    OR (company_id IS NULL AND has_role(auth.uid(), 'admin'::app_role))
  );
