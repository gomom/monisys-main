-- Roadmap Phase 2: purpose-separated roles.
--   analyst: investigates incidents and may view evidence (screenshots) with a stated purpose.
--   auditor: read-only access to configuration and the audit log; never sees evidence content.
-- Kept in its own migration: a new enum value cannot be used in the transaction that adds it.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'analyst';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'auditor';
