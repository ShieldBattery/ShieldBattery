-- Who first uploaded the file. NULL if no upload of it was ever recorded.
ALTER TABLE maps ADD COLUMN uploaded_by integer REFERENCES users (id);

UPDATE maps AS m
SET uploaded_by = u.uploaded_by
FROM (
  SELECT DISTINCT ON (map_hash) map_hash, uploaded_by
  FROM uploaded_maps_legacy
  ORDER BY map_hash, upload_date, id
) AS u
WHERE u.map_hash = m.hash;
