-- Campaigns: ordered lists of sandbox scenarios, on any maps, by one author. They have the same
-- visibility as scenarios: unlisted (only the author lists it, anyone with a link opens it), public
-- (the author's choice) and official (staff's).
CREATE TABLE campaigns (
  id uuid PRIMARY KEY DEFAULT sb_uuid(),
  author_id integer NOT NULL REFERENCES users (id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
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
  -- The campaign this one was copied from.
  copied_from uuid REFERENCES campaigns (id) ON DELETE SET NULL,
  deleted_at timestamptz,
  listed boolean NOT NULL GENERATED ALWAYS AS (
    (published_at IS NOT NULL OR official_at IS NOT NULL)
      AND delisted_at IS NULL AND deleted_at IS NULL
  ) STORED,
  CHECK ((official_at IS NULL) = (official_by IS NULL)),
  CHECK (official_at IS NULL OR delisted_at IS NULL),
  CHECK (delisted_note IS NULL OR delisted_at IS NOT NULL)
);

CREATE INDEX campaigns_author_index ON campaigns (author_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX campaigns_listed_index
  ON campaigns ((official_at IS NOT NULL) DESC, COALESCE(official_at, published_at) DESC, id)
  WHERE listed;

-- The scenarios of a campaign, in order.
CREATE TABLE campaign_scenarios (
  campaign_id uuid NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  -- Its place in the campaign, from 0.
  position integer NOT NULL CHECK (position >= 0),
  scenario_id uuid NOT NULL REFERENCES scenarios (id),
  -- The version of the scenario that players other than its author played when it was added (the
  -- published one while it was listed, else the newest), and whether it was listed then. A scenario
  -- by someone else than the campaign's author that has moved on from these since shows as changed.
  added_version integer NOT NULL CHECK (added_version >= 1),
  added_listed boolean NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, position),
  UNIQUE (campaign_id, scenario_id)
);

CREATE INDEX campaign_scenarios_scenario_index ON campaign_scenarios (scenario_id);

-- When a player last played a scenario from a campaign's page, so the Scenarios tab can offer to
-- carry on with it.
CREATE TABLE campaign_players (
  campaign_id uuid NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users (id),
  last_played_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, campaign_id)
);

CREATE INDEX campaign_players_recent_index ON campaign_players (user_id, last_played_at DESC);

CREATE TABLE campaign_reports (
  id uuid PRIMARY KEY DEFAULT sb_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('inappropriate', 'spam', 'broken', 'other')),
  note text,
  reported_by integer NOT NULL REFERENCES users (id),
  reported_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolved_by integer REFERENCES users (id),
  resolved_at timestamptz
);

CREATE INDEX campaign_reports_status_index ON campaign_reports (status, reported_at, id);
CREATE INDEX campaign_reports_campaign_index ON campaign_reports (campaign_id);
-- One open report per reporter and campaign, so repeating a report doesn't pile up rows.
CREATE UNIQUE INDEX campaign_reports_open_unique_index
  ON campaign_reports (reported_by, campaign_id)
  WHERE status = 'open';
