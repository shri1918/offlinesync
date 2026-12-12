-- An "existing application table" for the mapped project of offlinesync.e2e.toml (ADR-0015).
CREATE TABLE e2e_tasks (
  id text PRIMARY KEY, scope_key text NOT NULL, title text, n integer, status text, other boolean, notes text,
  app_only text DEFAULT 'untouched by sync');
