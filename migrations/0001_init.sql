CREATE TABLE users(
 id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','user')),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
 epoch INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL,
 auto_lock_minutes INTEGER NOT NULL DEFAULT 15
   CHECK(typeof(auto_lock_minutes) = 'integer' AND auto_lock_minutes BETWEEN 1 AND 1440)
);
CREATE TABLE credentials(
 uid TEXT PRIMARY KEY REFERENCES users(id), salt TEXT NOT NULL, verifier TEXT NOT NULL,
 recovery TEXT NOT NULL, wrapped TEXT NOT NULL, backup TEXT NOT NULL
);
CREATE TABLE invites(
 digest TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL,
 used_by TEXT UNIQUE REFERENCES users(id), revoked INTEGER, created INTEGER NOT NULL
);
CREATE TABLE sessions(
 digest TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id), epoch INTEGER NOT NULL,
 scope TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX session_user ON sessions(uid);
CREATE INDEX session_exp ON sessions(expires);
CREATE TABLE login_factors(
 uid TEXT PRIMARY KEY REFERENCES users(id), seed TEXT NOT NULL, last_step INTEGER NOT NULL
);
CREATE TABLE backup_codes(uid TEXT NOT NULL REFERENCES users(id), digest TEXT PRIMARY KEY);
CREATE TABLE vault_items(
 owner TEXT NOT NULL REFERENCES users(id), id TEXT NOT NULL, version INTEGER NOT NULL,
 box TEXT, updated INTEGER NOT NULL, PRIMARY KEY(owner,id)
);
CREATE INDEX item_page ON vault_items(owner,updated,id);
CREATE TABLE attempts(bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE audit_events(id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL,target TEXT NOT NULL, created INTEGER NOT NULL);
-- A failed conditional write must abort the whole D1 batch.
CREATE TABLE write_guard(ok INTEGER NOT NULL CHECK(ok=1));

-- No HTTP route can write to this table. A single insert runs the entire reset.
CREATE TABLE operator_resets(username TEXT NOT NULL);
CREATE TRIGGER apply_reset AFTER INSERT ON operator_resets
BEGIN
 SELECT RAISE(ABORT,'Not an administrator') WHERE NOT EXISTS
 (SELECT 1 FROM users WHERE username=NEW.username AND role='admin');
 UPDATE users SET epoch=epoch+1 WHERE username=NEW.username;
 DELETE FROM login_factors WHERE uid=(SELECT id FROM users WHERE username=NEW.username);
 DELETE FROM backup_codes WHERE uid=(SELECT id FROM users WHERE username=NEW.username);
 DELETE FROM sessions WHERE uid=(SELECT id FROM users WHERE username=NEW.username);
 INSERT INTO audit_events(actor,action,target,created)
 SELECT 'wrangler','admin-rebind',id,unixepoch() FROM users WHERE username=NEW.username;
 DELETE FROM operator_resets WHERE rowid=NEW.rowid;
END;

CREATE TABLE registration_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mode TEXT NOT NULL CHECK (mode IN ('invite', 'public'))
);
INSERT INTO registration_settings (id, mode) VALUES (1, 'invite');

-- Separate installation state from user records and recovery materials.
CREATE TABLE setup_claim (
 id INTEGER PRIMARY KEY CHECK(id=1),
 digest TEXT NOT NULL,
 issued INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 replaced INTEGER NOT NULL CHECK(replaced IN (0,1))
);
CREATE TABLE installation (
 id INTEGER PRIMARY KEY CHECK(id=1),
 site TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
 installed TEXT,
 worker TEXT,
 marker TEXT,
 initial_build TEXT,
 paused INTEGER NOT NULL DEFAULT 0
);
INSERT INTO installation(id) VALUES(1);
CREATE TABLE upgrades (
 id TEXT PRIMARY KEY,
 site TEXT NOT NULL,
 actor TEXT NOT NULL REFERENCES users(id),
 base TEXT NOT NULL,
 target TEXT NOT NULL,
 digest TEXT NOT NULL,
 manifest TEXT NOT NULL,
 created INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('approved','building','checking','done','failed','cancelled')),
 build TEXT,
 manual INTEGER NOT NULL DEFAULT 0,
 bookmark TEXT
);
CREATE UNIQUE INDEX single_upgrade ON upgrades(site) WHERE state IN ('approved','building','checking');
