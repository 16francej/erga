-- Cloudflare Access OAuth agent grants: bind each grant to its Access OAuth client_id so
-- Erga auto-creates a safe default Documents-only grant on first call, refuses revoked clients
-- immediately, and lets admins change a grant's scope in Settings.
ALTER TABLE agent_grants ADD COLUMN oauth_client_id TEXT;
CREATE UNIQUE INDEX agent_grants_oauth_client
  ON agent_grants (provider, subject, oauth_client_id)
  WHERE oauth_client_id IS NOT NULL;
