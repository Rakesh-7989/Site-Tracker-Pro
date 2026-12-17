-- Drawings are listed by the register too. Store signatures separately so
-- general drawing reads never include a signer's data URL.
ALTER TABLE drawings ADD COLUMN parent_id TEXT REFERENCES drawings(id) ON DELETE SET NULL;
ALTER TABLE drawings ADD COLUMN change_note TEXT;
ALTER TABLE drawings ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'not_requested'
  CHECK (approval_status IN ('not_requested','pending','approved','rejected','locked'));
ALTER TABLE drawings ADD COLUMN approved_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE drawings ADD COLUMN approved_at TEXT;
ALTER TABLE drawings ADD COLUMN approver_name TEXT;
ALTER TABLE drawings ADD COLUMN decision_id TEXT;
CREATE TABLE drawing_signatures (
  drawing_id TEXT PRIMARY KEY REFERENCES drawings(id) ON DELETE CASCADE,
  signature TEXT NOT NULL,
  share_id TEXT REFERENCES share_links(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_drawing_approval ON drawings(project_id,approval_status);
CREATE INDEX idx_drawing_parent ON drawings(parent_id);

-- One verified view can cover multiple drawing decisions. The short-lived
-- grant is invalidated by revocation and expires even for unlimited links.
CREATE TABLE share_review_grants (
  id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_share_review_grants ON share_review_grants(share_id,expires_at);
CREATE TRIGGER expire_review_access AFTER UPDATE OF revoked_at, password_hash, otp, expires_at, max_views ON share_links
BEGIN
  DELETE FROM share_review_grants WHERE share_id = NEW.id;
END;
