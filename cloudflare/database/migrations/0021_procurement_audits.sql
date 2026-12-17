-- Preserve the original D1 checklist status constraint while retaining the
-- detailed audit outcome (passed/failed are both legacy 'completed').
ALTER TABLE inspection_checklists ADD COLUMN kind TEXT NOT NULL DEFAULT 'other';
ALTER TABLE inspection_checklists ADD COLUMN audit_status TEXT;
ALTER TABLE inspection_checklists ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE inspection_checklists ADD COLUMN updated_at TEXT;
ALTER TABLE inspection_results ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE consultancy_reports ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE consultancy_reports ADD COLUMN updated_at TEXT;

ALTER TABLE po_receipts ADD COLUMN invoice_id TEXT REFERENCES invoices(id) ON DELETE RESTRICT;
ALTER TABLE po_receipts ADD COLUMN matched_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE po_receipts ADD COLUMN match_status TEXT NOT NULL DEFAULT 'unmatched'
  CHECK (match_status IN ('unmatched','partial','matched','disputed'));
ALTER TABLE po_receipts ADD COLUMN matched_at TEXT;
ALTER TABLE po_receipts ADD COLUMN matched_by TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX idx_po_receipt_invoice ON po_receipts(invoice_id);
ALTER TABLE purchase_orders ADD COLUMN delivery_date TEXT;

ALTER TABLE time_entries ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (approval_status IN ('pending','approved','rejected'));
ALTER TABLE time_entries ADD COLUMN approved_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE time_entries ADD COLUMN approved_at TEXT;
ALTER TABLE time_entries ADD COLUMN billed INTEGER NOT NULL DEFAULT 0 CHECK (billed IN (0,1));
ALTER TABLE time_entries ADD COLUMN billed_invoice_id TEXT REFERENCES invoices(id) ON DELETE RESTRICT;
ALTER TABLE time_entries ADD COLUMN phase_id TEXT REFERENCES fee_phases(id) ON DELETE SET NULL;
CREATE INDEX idx_time_pending ON time_entries(project_id,approval_status,billed);
