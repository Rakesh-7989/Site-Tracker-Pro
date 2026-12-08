-- Migration 0019: Schema & Index Hardening (Multi-Agent Audit Wave 1A)
-- 1. Expand plan_payments.status CHECK to allow 'failed' and 'partial' from Razorpay webhooks.
-- 2. Add razorpay_webhook_events for webhook event idempotency.
-- 3. Fix duplicate index name on project_access_requests, add partial unique indexes on project_partner_orgs,
--    and add missing indexes on ra_bills, labour_register, payments, and billing_history.

PRAGMA foreign_keys = OFF;

CREATE TABLE plan_payments_new (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  plan         TEXT NOT NULL CHECK (plan IN ('basic','pro','business')),
  period       TEXT NOT NULL CHECK (period IN ('monthly','annual')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  link_id      TEXT NOT NULL UNIQUE,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','partial','expired','cancelled')),
  paid_at      TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO plan_payments_new (id, org_id, plan, period, amount_paise, link_id, status, paid_at, created_at)
SELECT id, org_id, plan, period, amount_paise, link_id, status, paid_at, created_at FROM plan_payments;

DROP TABLE plan_payments;
ALTER TABLE plan_payments_new RENAME TO plan_payments;

CREATE INDEX IF NOT EXISTS idx_plan_payments_org ON plan_payments(org_id);
CREATE INDEX IF NOT EXISTS idx_plan_payments_link ON plan_payments(link_id);

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS razorpay_webhook_events (
  event_id    TEXT PRIMARY KEY,
  event_type  TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_project_access_requests_status
  ON project_access_requests(status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_orgs_bound
  ON project_partner_orgs(project_id, org_id)
  WHERE org_id IS NOT NULL AND status != 'revoked';

CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_orgs_pending_scope
  ON project_partner_orgs(project_id, scope)
  WHERE status = 'invited';

CREATE INDEX IF NOT EXISTS idx_ra_bills_project ON ra_bills(project_id, bill_date DESC);
CREATE INDEX IF NOT EXISTS idx_labour_register_project ON labour_register(project_id);
CREATE INDEX IF NOT EXISTS idx_payments_invoice_ref ON payments(invoice_id, reference_number);
CREATE INDEX IF NOT EXISTS idx_billing_history_org_ext ON billing_history(org_id, external_id);
