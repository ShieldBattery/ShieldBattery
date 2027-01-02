-- How the bases of maps mine, measured on players' PCs and checked by server-rs before it's kept. A
-- base doesn't belong to a map file: every file that has the same one shares what is known of it.
CREATE TABLE mining_rates (
  -- The SHA-256 of everything that can change how the base mines
  base_key BYTEA NOT NULL,
  race race NOT NULL CHECK (race <> 'r'),
  -- The version of what the engine measures. Rates of different versions can't be compared.
  results_version INTEGER NOT NULL,
  -- What each mineral field and geyser gives: `RaceMining` in server-rs
  rates JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (base_key, race)
);
