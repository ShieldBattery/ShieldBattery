-- Sandbox scenarios saved to players' accounts. A scenario's id is the `id` of its file, which the
-- app picks when the scenario is first saved.
CREATE TABLE scenarios (
  id uuid PRIMARY KEY,
  author_id integer NOT NULL REFERENCES users (id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- The newest version, the one its author plays.
  current_version integer NOT NULL DEFAULT 1,
  -- The version everyone else plays while the scenario is listed: the newest one its author passed,
  -- or the newest one at all where it has no goals to pass. NULL until it was first listed.
  published_version integer,
  -- When its author made it public. NULL while unlisted.
  published_at timestamptz,
  -- When staff made it official, which lists it whether or not its author made it public.
  official_at timestamptz,
  official_by integer REFERENCES users (id),
  -- When staff took it out of the listings. Only staff can list it again; its author keeps it and
  -- links to it keep working.
  delisted_at timestamptz,
  delisted_by integer REFERENCES users (id),
  delisted_note text,
  -- The scenario this one was copied from.
  copied_from uuid REFERENCES scenarios (id) ON DELETE SET NULL,
  -- The game the scenario's position was taken from, credited wherever the scenario is shown. Set
  -- when it is first saved and carried over to copies; its author can't remove it.
  from_game_id uuid REFERENCES games (id) ON DELETE SET NULL,
  deleted_at timestamptz,
  listed boolean NOT NULL GENERATED ALWAYS AS (
    (published_at IS NOT NULL OR official_at IS NOT NULL)
      AND delisted_at IS NULL AND deleted_at IS NULL
  ) STORED,
  CHECK (current_version >= 1),
  CHECK (published_version IS NULL OR published_version BETWEEN 1 AND current_version),
  CHECK (
    published_version IS NOT NULL
      OR ((published_at IS NULL AND official_at IS NULL) OR delisted_at IS NOT NULL
        OR deleted_at IS NOT NULL)
  ),
  CHECK ((official_at IS NULL) = (official_by IS NULL)),
  CHECK (official_at IS NULL OR delisted_at IS NULL),
  CHECK (delisted_note IS NULL OR delisted_at IS NOT NULL)
);

CREATE INDEX scenarios_author_index ON scenarios (author_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX scenarios_listed_index
  ON scenarios ((official_at IS NOT NULL) DESC, COALESCE(official_at, published_at) DESC, id)
  WHERE listed;
CREATE INDEX scenarios_copied_from_index ON scenarios (copied_from) WHERE copied_from IS NOT NULL;

-- Each version of a scenario. A change to what an attempt is asked to do (the challenge hash) or to
-- the reference run makes a new version; any other change rewrites the newest version's content.
CREATE TABLE scenario_versions (
  scenario_id uuid NOT NULL REFERENCES scenarios (id) ON DELETE CASCADE,
  version integer NOT NULL,
  -- The map file the version is played on.
  map_id uuid NOT NULL REFERENCES maps (id),
  -- `scenarioChallengeHash` of the version's content.
  challenge_hash text NOT NULL,
  -- A hash of the version's reference run, NULL where it has none.
  reference_hash text,
  -- The sha256 of the content's JSON, in hex, which names its gzipped file in the file store
  -- (`scenarios/<content_hash>.json.gz`).
  content_hash text NOT NULL,
  -- The size of the content's JSON in bytes.
  content_size integer NOT NULL,
  -- The `updatedAt` written in the content.
  content_updated_at timestamptz NOT NULL,
  has_goals boolean NOT NULL,
  has_reference boolean NOT NULL,
  -- The headline metric of the version's levels, NULL where it has none.
  headline text,
  -- The local player's race, and the races of the computers they play against.
  race text NOT NULL CHECK (race IN ('p', 't', 'z')),
  opponent_races text[] NOT NULL CHECK (opponent_races <@ ARRAY['p', 't', 'z']),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- When the scenario's author first passed this version.
  author_passed_at timestamptz,
  PRIMARY KEY (scenario_id, version)
);

CREATE INDEX scenario_versions_content_hash_index ON scenario_versions (content_hash);
CREATE INDEX scenario_versions_map_index ON scenario_versions (map_id);

-- A player's progress at one version of a scenario.
CREATE TABLE scenario_progress (
  user_id integer NOT NULL REFERENCES users (id),
  scenario_id uuid NOT NULL REFERENCES scenarios (id) ON DELETE CASCADE,
  version integer NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  passes integer NOT NULL DEFAULT 0,
  -- The best passing attempt at a version with levels: its headline value, tier and MMR.
  best_value integer,
  best_tier text,
  best_mmr integer,
  last_played_at timestamptz NOT NULL,
  first_passed_at timestamptz,
  PRIMARY KEY (user_id, scenario_id, version),
  FOREIGN KEY (scenario_id, version) REFERENCES scenario_versions (scenario_id, version)
    ON DELETE CASCADE,
  CHECK ((best_value IS NULL) = (best_tier IS NULL) AND (best_value IS NULL) = (best_mmr IS NULL))
);

CREATE INDEX scenario_progress_recent_index ON scenario_progress (user_id, last_played_at DESC);
CREATE INDEX scenario_progress_scenario_index ON scenario_progress (scenario_id);

CREATE TABLE scenario_reports (
  id uuid PRIMARY KEY DEFAULT sb_uuid(),
  scenario_id uuid NOT NULL REFERENCES scenarios (id) ON DELETE CASCADE,
  -- The version the reporter was shown.
  version integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('inappropriate', 'spam', 'broken', 'other')),
  note text,
  reported_by integer NOT NULL REFERENCES users (id),
  reported_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolved_by integer REFERENCES users (id),
  resolved_at timestamptz
);

CREATE INDEX scenario_reports_status_index ON scenario_reports (status, reported_at, id);
CREATE INDEX scenario_reports_scenario_index ON scenario_reports (scenario_id);
-- One open report per reporter and scenario, so repeating a report doesn't pile up rows.
CREATE UNIQUE INDEX scenario_reports_open_unique_index
  ON scenario_reports (reported_by, scenario_id)
  WHERE status = 'open';
