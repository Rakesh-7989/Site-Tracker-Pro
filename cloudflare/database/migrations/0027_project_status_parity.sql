-- Preserve Supabase 193 lifecycle states and existing D1 draft/archived rows.
-- Keep the parent table in place so project children never cascade-delete.
DROP INDEX idx_projects_status;
ALTER TABLE projects RENAME COLUMN status TO previous_status;
ALTER TABLE projects ADD COLUMN status TEXT DEFAULT 'active'
  CHECK (status IN ('draft', 'active', 'on_hold', 'paused', 'deactivated', 'completed', 'cancelled', 'archived'));
UPDATE projects SET status = previous_status;
ALTER TABLE projects DROP COLUMN previous_status;
CREATE INDEX idx_projects_status ON projects(status);
