CREATE TABLE IF NOT EXISTS studio_projects (
  tenant_ref TEXT NOT NULL,
  project_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_ref, project_id)
);

CREATE TABLE IF NOT EXISTS studio_project_members (
  tenant_ref TEXT NOT NULL,
  project_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_ref, project_id, actor_id),
  FOREIGN KEY (tenant_ref, project_id)
    REFERENCES studio_projects(tenant_ref, project_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS studio_project_invites (
  invite_sha256 TEXT PRIMARY KEY CHECK (length(invite_sha256) = 64),
  tenant_ref TEXT NOT NULL,
  project_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
  created_by TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_ref, project_id)
    REFERENCES studio_projects(tenant_ref, project_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reference_assets (
  asset_id TEXT NOT NULL,
  tenant_ref TEXT NOT NULL,
  project_id TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  media_type TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg')),
  width INTEGER NOT NULL CHECK (width BETWEEN 300 AND 6000),
  height INTEGER NOT NULL CHECK (height BETWEEN 300 AND 6000),
  object_key TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_ref, project_id, asset_id),
  UNIQUE (tenant_ref, project_id, sha256),
  FOREIGN KEY (tenant_ref, project_id)
    REFERENCES studio_projects(tenant_ref, project_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS studio_project_members_actor_idx
  ON studio_project_members(tenant_ref, actor_id, project_id);

CREATE INDEX IF NOT EXISTS studio_project_invites_project_idx
  ON studio_project_invites(tenant_ref, project_id, expires_at);

CREATE INDEX IF NOT EXISTS reference_assets_project_idx
  ON reference_assets(tenant_ref, project_id, created_at);
