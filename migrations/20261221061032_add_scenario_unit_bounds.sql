-- The box, in map pixels, that the units of a scenario version stand in when it starts
-- (`{ left, top, right, bottom }` of their positions), which scenario thumbnails are cropped to.
-- NULL for a version without units, and for versions saved before it was stored.
ALTER TABLE scenario_versions ADD COLUMN unit_bounds jsonb;
