-- Create app_rules table for productivity classification
CREATE TABLE public.app_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  app_name text NOT NULL,
  category text NOT NULL DEFAULT 'neutral',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id, app_name)
);

ALTER TABLE public.app_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Company members can view app_rules"
  ON public.app_rules FOR SELECT TO authenticated
  USING (company_id = get_user_company_id(auth.uid()));

CREATE POLICY "Admins can manage app_rules"
  ON public.app_rules FOR ALL TO authenticated
  USING (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (company_id = get_user_company_id(auth.uid()) AND has_role(auth.uid(), 'admin'::app_role));