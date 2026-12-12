-- The example's own application schema: what an existing app already has before adding OfflineSync.
-- OfflineSync does not own these tables; `offlinesync-server table-setup` only adds three columns, an
-- index and a trigger to `items` (see offlinesync.toml and docs/guides/server.md).

CREATE TABLE teams (
  id text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE app_users (
  id text PRIMARY KEY,
  name text NOT NULL,
  team_id text NOT NULL REFERENCES teams (id)
);

CREATE TABLE items (
  id text PRIMARY KEY,                         -- devices create ids (UUIDv7) offline
  team_id text NOT NULL REFERENCES teams (id), -- the sync scope: "team:<team_id>"
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  location text,
  checked boolean NOT NULL DEFAULT false,
  unit_cost numeric(10, 2),                    -- internal: not in the sync mapping, never sent to devices
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO teams (id, name) VALUES ('north', 'North warehouse'), ('south', 'South warehouse');
INSERT INTO app_users (id, name, team_id) VALUES
  ('ana', 'Ana', 'north'),
  ('ben', 'Ben', 'north'),
  ('cy', 'Cy', 'south');
INSERT INTO items (id, team_id, name, quantity, location, unit_cost) VALUES
  ('seed-north-1', 'north', 'Pallet wrap', 12, 'A1', 18.50),
  ('seed-north-2', 'north', 'Safety gloves (L)', 3, 'B4', 4.20),
  ('seed-south-1', 'south', 'Label printer rolls', 40, 'C2', 2.10);
