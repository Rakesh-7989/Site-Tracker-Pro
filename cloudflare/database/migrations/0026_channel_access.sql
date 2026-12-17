-- Existing channels remain organization channels. Private conversations are
-- readable only through chat_channel_members, including on the original API.
ALTER TABLE chat_channels ADD COLUMN kind TEXT NOT NULL DEFAULT 'channel' CHECK(kind IN ('channel','dm'));
ALTER TABLE chat_channels ADD COLUMN scope TEXT NOT NULL DEFAULT 'org' CHECK(scope IN ('org','project'));
ALTER TABLE chat_channels ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE;
ALTER TABLE chat_channels ADD COLUMN visibility TEXT NOT NULL DEFAULT 'open' CHECK(visibility IN ('open','managers','private'));
ALTER TABLE chat_channels ADD COLUMN stream_key TEXT;
ALTER TABLE chat_channels ADD COLUMN display_name TEXT;
CREATE UNIQUE INDEX idx_stream_key ON chat_channels(org_id,stream_key);
CREATE INDEX idx_chat_user_channels ON chat_channel_members(profile_id,channel_id);
CREATE INDEX idx_channel_project ON chat_channels(project_id);
