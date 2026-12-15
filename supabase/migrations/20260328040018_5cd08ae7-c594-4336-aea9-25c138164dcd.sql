
ALTER TABLE public.devices ADD COLUMN department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL;
