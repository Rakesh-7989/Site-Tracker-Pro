-- Optimistic edits and display fields used by the field app.
ALTER TABLE tasks ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tasks ADD COLUMN assignee_name TEXT;
ALTER TABLE milestones ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE milestones ADD COLUMN completed_date TEXT;
ALTER TABLE attendance ADD COLUMN overtime REAL CHECK(overtime >= 0);
ALTER TABLE attendance ADD COLUMN location_id TEXT;
ALTER TABLE leads ADD COLUMN converted_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE lead_quotations ADD COLUMN title TEXT;
ALTER TABLE lead_quotations ADD COLUMN sent_at TEXT;
ALTER TABLE lead_quotations ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;

-- D1 cannot widen the old agreement status CHECK with ALTER COLUMN.
-- Preserve all legacy records, including their historical 'expired' state.
CREATE TABLE lead_agreements_v2 (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  title TEXT,
  amount REAL NOT NULL DEFAULT 0 CHECK (amount >= 0),
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending','signed','rejected','cancelled','expired')),
  signed_at TEXT, signed_by TEXT, notes TEXT,
  quotation_id TEXT REFERENCES lead_quotations(id) ON DELETE SET NULL,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO lead_agreements_v2 (id,lead_id,status,signed_at,created_at)
  SELECT id,lead_id,status,signed_at,created_at FROM lead_agreements;
DROP TABLE lead_agreements;
ALTER TABLE lead_agreements_v2 RENAME TO lead_agreements;
CREATE INDEX idx_lead_agreements_lead ON lead_agreements(lead_id);
CREATE UNIQUE INDEX uq_lead_agreements_quotation ON lead_agreements(quotation_id) WHERE quotation_id IS NOT NULL;
