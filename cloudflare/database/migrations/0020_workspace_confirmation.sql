-- SiteTrack Pro — Cloudflare D1 Migration 0020
-- Workspace confirmation email flow
--
-- Adds status column to organizations and email confirmation token
-- for the self-service signup flow.
--
-- Adaptations for D1:
--   - timestamptz -> TEXT
--   - gen_random_uuid() -> application generates UUIDs
PRAGMA foreign_keys = ON;

-- ── 1. Add status column to organizations ──
ALTER TABLE organizations ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'suspended', 'removed'));
CREATE INDEX IF NOT EXISTS idx_organizations_status ON organizations(status);

-- ── 2. Add email confirmation token column ──
ALTER TABLE organizations ADD COLUMN email_confirmation_token TEXT UNIQUE;
CREATE INDEX IF NOT EXISTS idx_organizations_email_token ON organizations(email_confirmation_token);

-- ── 3. Seed data: set existing orgs to active ──
UPDATE organizations SET status = 'active' WHERE status IS NULL OR status = '';
