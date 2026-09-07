CREATE TABLE IF NOT EXISTS studio_project_links (
  tenant_ref TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  clip_number INTEGER NOT NULL CHECK (clip_number BETWEEN 1 AND 10000),
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_ref, episode_id, project_id),
  UNIQUE (tenant_ref, episode_id, clip_number),
  FOREIGN KEY (tenant_ref, project_id)
    REFERENCES studio_projects(tenant_ref, project_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS studio_project_links_project_idx
  ON studio_project_links(tenant_ref, project_id);
