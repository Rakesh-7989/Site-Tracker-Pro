-- Platform staff assignment, org branding and support.
ALTER TABLE signup_requests ADD COLUMN assigned_staff_id TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_signup_assigned ON signup_requests(assigned_staff_id,status);
-- Imported staff tiers were stored in profiles. Only copy for existing platform admins.
UPDATE users SET staff_tier = (SELECT staff_tier FROM profiles WHERE id = users.id)
 WHERE is_platform_admin=1 AND staff_tier IS NULL
 AND EXISTS (SELECT 1 FROM profiles WHERE id=users.id AND is_staff=1 AND staff_tier IN ('owner','head','member'));
CREATE TABLE IF NOT EXISTS support_tickets (
 id TEXT PRIMARY KEY, org_id TEXT REFERENCES organizations(id) ON DELETE SET NULL,
 subject TEXT NOT NULL, body TEXT NOT NULL, "from" TEXT NOT NULL, email TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','replied','closed')),
 messages TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(messages) AND json_type(messages)='array'),
 created TEXT NOT NULL DEFAULT (datetime('now')), replied_at TEXT, closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_support_created ON support_tickets(created);
