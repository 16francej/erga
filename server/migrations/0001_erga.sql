-- Erga's server database, in D1 (applied by deploy/deployer/ before each deploy;
-- locally by cloudflare/dev.ts). A document's content and live room stay in its
-- own Durable Object (DocHost), named by the document's id.
--
-- Filename kept as 0001_erga.sql so existing databases that already ran the
-- pre-squash migrations treat it as applied and never re-run it, and so
-- deploy/pipeline/pipeline.ts continues to recognize Erga databases.
-- Times are milliseconds since the epoch; logins are lowercase.

-- Accounts and sign-in.

CREATE TABLE users (
  login TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created INTEGER NOT NULL,
  added_by TEXT,
  last_seen INTEGER,
  added_via TEXT,
  access TEXT,
  avatar TEXT,
  sessions INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  login TEXT NOT NULL,
  handle TEXT,
  created INTEGER NOT NULL,
  last_used INTEGER,
  groups TEXT,
  PRIMARY KEY (provider, subject)
);
CREATE UNIQUE INDEX identities_one_per_provider ON identities (login, provider);

CREATE TABLE emails (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  login TEXT NOT NULL,
  seen INTEGER NOT NULL,
  PRIMARY KEY (provider, subject, email)
);
CREATE INDEX emails_by_email ON emails (email);
CREATE INDEX emails_by_login ON emails (login);

CREATE TABLE people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  subject TEXT,
  handle TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'write', 'read')),
  created INTEGER NOT NULL,
  added_by TEXT,
  added_via TEXT,
  login TEXT,
  UNIQUE (provider, handle)
);
CREATE INDEX people_subject ON people (provider, subject);

CREATE TABLE access_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('everybody', 'workspace', 'github_org', 'account', 'email')),
  value TEXT NOT NULL DEFAULT '',
  access TEXT NOT NULL CHECK (access IN ('none', 'read', 'write')),
  created INTEGER NOT NULL,
  added_by TEXT,
  added_via TEXT,
  UNIQUE (kind, value)
);

-- Server settings, encrypted keys, and agent authorization.

CREATE TABLE server_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated INTEGER NOT NULL,
  updated_by TEXT,
  updated_via TEXT
);

CREATE TABLE server_config_versions (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  by TEXT NOT NULL,
  changes TEXT NOT NULL,
  via TEXT
);

CREATE TABLE credentials (
  name TEXT PRIMARY KEY,
  iv TEXT NOT NULL,
  data TEXT NOT NULL,
  last4 TEXT NOT NULL,
  updated INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_via TEXT
);

CREATE TABLE person_keys (
  login TEXT NOT NULL,
  name TEXT NOT NULL,
  iv TEXT NOT NULL,
  data TEXT NOT NULL,
  last4 TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (login, name)
);

CREATE TABLE agent_grants (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  label TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('document', 'documents', 'admin')),
  doc_id TEXT,
  expires INTEGER NOT NULL,
  created INTEGER NOT NULL,
  last_used INTEGER,
  revoked INTEGER,
  exchange TEXT
);
CREATE INDEX agent_grants_login ON agent_grants (login, created);

CREATE TABLE device_codes (
  device_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  approve_state TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  challenge TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  code TEXT,
  expires INTEGER NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX idx_device_codes_expires ON device_codes (expires);

CREATE TABLE oauth_handoffs (
  handoff_hash TEXT PRIMARY KEY,
  outcome TEXT NOT NULL,
  expires INTEGER NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX idx_oauth_handoffs_expires ON oauth_handoffs (expires);

-- Documents, sharing, and access requests.

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  title_set INTEGER NOT NULL DEFAULT 0,
  slug_set INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  modified INTEGER,
  expires INTEGER,
  page_llm INTEGER NOT NULL DEFAULT 0,
  page_llm_model TEXT,
  scratch INTEGER NOT NULL DEFAULT 0,
  page_llm_guests INTEGER NOT NULL DEFAULT 0,
  pages INTEGER,
  UNIQUE (owner, slug)
);

CREATE TABLE permissions (
  doc_id TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  login TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'commenter', 'viewer')),
  granted INTEGER NOT NULL,
  granted_by TEXT,
  granted_via TEXT,
  archived INTEGER,
  PRIMARY KEY (doc_id, login)
);
CREATE INDEX permissions_by_login ON permissions (login);

CREATE TABLE slug_history (
  owner TEXT NOT NULL,
  slug TEXT NOT NULL,
  doc_id TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  PRIMARY KEY (owner, slug)
);

CREATE TABLE access_requests (
  doc_id TEXT NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  login TEXT NOT NULL,
  asked INTEGER NOT NULL,
  declined INTEGER,
  PRIMARY KEY (doc_id, login)
);

-- Usage, analytics, feedback, and health.

CREATE TABLE page_llm_use (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  model TEXT NOT NULL,
  at INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'finished'
);
CREATE INDEX page_llm_use_at ON page_llm_use (at);
CREATE INDEX page_llm_use_login_at ON page_llm_use (login, at);

CREATE TABLE activity_days (
  day INTEGER NOT NULL,
  login TEXT NOT NULL,
  metric TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, login, metric)
);

CREATE TABLE feedback (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  login TEXT NOT NULL,
  via TEXT,
  page TEXT,
  at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'unresolved',
  context TEXT
);
CREATE INDEX feedback_at ON feedback (at);

CREATE TABLE health (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  at INTEGER NOT NULL,
  version TEXT,
  ok INTEGER NOT NULL,
  checks TEXT NOT NULL
);

-- Instance deploys and removed domains.

CREATE TABLE deploy_spec (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  spec TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE deploy_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  command TEXT NOT NULL,
  source TEXT NOT NULL,
  sha TEXT,
  started INTEGER NOT NULL,
  alive INTEGER NOT NULL,
  state TEXT NOT NULL,
  log TEXT NOT NULL DEFAULT ''
);

CREATE TABLE deploy_control (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  auto INTEGER NOT NULL DEFAULT 0,
  ask TEXT,
  ask_by TEXT,
  ask_at INTEGER,
  looked INTEGER,
  head TEXT,
  error TEXT,
  commits TEXT NOT NULL DEFAULT '[]',
  auto_mode TEXT NOT NULL DEFAULT 'commits',
  latest_release TEXT
);

CREATE TABLE removed_domains (
  domain TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
