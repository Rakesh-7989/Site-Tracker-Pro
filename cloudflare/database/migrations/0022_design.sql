-- The app supports free-form drawing types and separate revision labels.
ALTER TABLE drawings ADD COLUMN drawing_type TEXT;
ALTER TABLE drawings ADD COLUMN superseded_by TEXT REFERENCES drawings(id) ON DELETE SET NULL;
ALTER TABLE drawings ADD COLUMN preview_url TEXT;
ALTER TABLE drawings ADD COLUMN design_stage TEXT NOT NULL DEFAULT 'concept';
ALTER TABLE drawings ADD COLUMN released_to TEXT NOT NULL DEFAULT '[]';
ALTER TABLE interior_rooms ADD COLUMN notes TEXT;
ALTER TABLE room_installations ADD COLUMN notes TEXT;
-- Legacy D1 supports planned/done/cancelled. Distinguish ordered from planned
-- without rebuilding the table or changing existing records.
ALTER TABLE room_installations ADD COLUMN ordered INTEGER NOT NULL DEFAULT 0 CHECK (ordered IN (0,1));

CREATE INDEX idx_collection_documents_doc ON collection_documents(document_id);
