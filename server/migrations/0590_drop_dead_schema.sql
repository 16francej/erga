-- erga: destructive
-- Drops three unused tables (agent_tokens, token_requests, invites), thirteen unused columns, and pre-0250 account access rules.

DELETE FROM access_rules WHERE kind NOT IN ('workspace', 'github_org');

DROP INDEX IF EXISTS agent_tokens_by_login;
DROP TABLE IF EXISTS agent_tokens;

DROP INDEX IF EXISTS token_requests_asked_from;
DROP TABLE IF EXISTS token_requests;

DROP TABLE IF EXISTS invites;

DROP INDEX IF EXISTS feedback_open;
ALTER TABLE feedback DROP COLUMN target;
ALTER TABLE feedback DROP COLUMN issue;
ALTER TABLE feedback DROP COLUMN tried;

ALTER TABLE users DROP COLUMN deploy;
ALTER TABLE users DROP COLUMN github_id;
ALTER TABLE users DROP COLUMN listed;

ALTER TABLE documents DROP COLUMN test;
ALTER TABLE documents DROP COLUMN kind;
ALTER TABLE documents DROP COLUMN reader_agent;
ALTER TABLE documents DROP COLUMN reader_bars;

ALTER TABLE identities DROP COLUMN orgs;
ALTER TABLE identities DROP COLUMN orgs_checked;
ALTER TABLE identities DROP COLUMN hd;
