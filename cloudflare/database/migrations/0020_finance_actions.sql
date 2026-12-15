-- Monetary amounts follow D1 invoices (INR). Signup plan catalogue is in paise.
ALTER TABLE signup_requests ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unpaid'
  CHECK(payment_status IN ('unpaid','paid','waived'));
ALTER TABLE signup_requests ADD COLUMN utr TEXT;
ALTER TABLE signup_requests ADD COLUMN paid_amount_paise INTEGER;
CREATE UNIQUE INDEX idx_signup_claim_ref ON signup_requests(utr) WHERE utr IS NOT NULL;

ALTER TABLE ra_bills ADD COLUMN retention_released INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ra_bills ADD COLUMN retention_released_at TEXT;
ALTER TABLE ra_bills ADD COLUMN retention_released_by TEXT REFERENCES users(id);
CREATE INDEX idx_mb_ra_scope ON measurement_book(project_id, ra_bill_id, status);
ALTER TABLE invoices ADD COLUMN source TEXT;
ALTER TABLE invoices ADD COLUMN period_from TEXT;
ALTER TABLE invoices ADD COLUMN period_to TEXT;
ALTER TABLE invoices ADD COLUMN retainer_id TEXT REFERENCES retainers(id);
ALTER TABLE invoices ADD COLUMN overdue INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_invoice_retainer_period ON invoices(retainer_id, period_from, period_to);

-- Preserve invoice-only payments and their Razorpay foreign keys.
CREATE TABLE ra_receipts (
  id TEXT PRIMARY KEY,
  ra_bill_id TEXT NOT NULL REFERENCES ra_bills(id),
  amount REAL NOT NULL CHECK(amount>0),
  payment_date TEXT NOT NULL,
  method TEXT NOT NULL CHECK(method IN ('bank','cash','upi','cheque','other')),
  reference_number TEXT,
  recorded_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_receipts_bill ON ra_receipts(ra_bill_id);
CREATE VIEW finance_receipts AS
 SELECT p.id,i.project_id,'invoice' AS target_type,p.invoice_id AS target_id,p.amount,p.payment_date,
        p.method,p.reference_number,p.recorded_by,p.created_at
 FROM payments p JOIN invoices i ON i.id=p.invoice_id
 UNION ALL
 SELECT r.id,b.project_id,'ra_bill',r.ra_bill_id,r.amount,r.payment_date,r.method,r.reference_number,r.recorded_by,r.created_at
 FROM ra_receipts r JOIN ra_bills b ON b.id=r.ra_bill_id;
