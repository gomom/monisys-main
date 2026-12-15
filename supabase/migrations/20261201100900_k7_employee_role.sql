-- K7 (Kickidler gap analysis G17, G22): the employee role (self-monitoring portal only).
-- Its own migration: a new enum value cannot be used in the transaction that adds it.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'employee';
