-- Recomputes the current file and the `listed` flag of the given families.
--
-- The current file of a family with a listed file is its default pick while that is listed.
-- Otherwise it's derived from the listed files: the most games in the last 28 days, then the most
-- games ever, then the newest. A derived current file only gives way to a more played one when that
-- one leads it by at least 25% and 10 games in the last 28 days, so files played about equally don't
-- keep swapping places. With `keep_current` false, the derived file is picked without that margin
-- (e.g. right after staff clear their pick). A current file that stopped being listed is always
-- replaced.
--
-- The current file of a family with no listed file is the newest, whatever is picked or played most.
-- A file joins a family holding one with the same scenario by itself, whoever uploads it, so such a
-- copy of someone else's file counts as being as old as that file, and gives way to it.
CREATE OR REPLACE FUNCTION refresh_map_families(ids uuid[], keep_current boolean DEFAULT true)
  RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM lock_map_families();

  WITH members AS (
    SELECT m.family_id, m.id, m.listed, m.first_seen_at,
      COALESCE(s.games_28d, 0) AS games_28d,
      COALESCE(s.games_total, 0) AS games_total,
      bool_or(m.listed) OVER (PARTITION BY m.family_id) AS family_listed,
      first_value(m.first_seen_at) OVER same_scenario AS scenario_seen_at,
      m.uploaded_by IS DISTINCT FROM first_value(m.uploaded_by) OVER same_scenario AS is_copy
    FROM maps m
    LEFT JOIN map_stats s ON s.map_id = m.id
    LEFT JOIN map_analysis a ON a.map_id = m.id
    WHERE m.family_id = ANY(ids)
    WINDOW same_scenario AS (
      PARTITION BY m.family_id, COALESCE(a.chk_hash, uuid_send(m.id))
      ORDER BY m.first_seen_at, m.id
    )
  ),
  derived AS (
    SELECT DISTINCT ON (family_id) family_id, id, games_28d
    FROM members
    WHERE listed
    ORDER BY family_id, games_28d DESC, games_total DESC, first_seen_at DESC, id
  ),
  picked AS (
    SELECT d.family_id, true AS family_listed,
      CASE
        WHEN pick.id IS NOT NULL THEN pick.id
        WHEN keep_current AND incumbent.id IS NOT NULL
          AND NOT (
            d.games_28d >= incumbent.games_28d * 1.25
            AND d.games_28d - incumbent.games_28d >= 10
          )
          THEN incumbent.id
        ELSE d.id
      END AS current_map_id
    FROM derived d
    INNER JOIN map_families f ON f.id = d.family_id
    LEFT JOIN members pick
      ON pick.family_id = f.id AND pick.id = f.default_map_id AND pick.listed
    LEFT JOIN members incumbent
      ON incumbent.family_id = f.id AND incumbent.id = f.current_map_id AND incumbent.listed
    UNION ALL
    (
      SELECT DISTINCT ON (family_id) family_id, false, id
      FROM members
      WHERE NOT family_listed
      ORDER BY family_id, CASE WHEN is_copy THEN scenario_seen_at ELSE first_seen_at END DESC,
        is_copy, first_seen_at DESC, id
    )
  )
  UPDATE map_families f
  SET current_map_id = p.current_map_id, listed = p.family_listed, updated_at = now()
  FROM picked p
  WHERE f.id = p.family_id
    AND (f.current_map_id, f.listed) IS DISTINCT FROM (p.current_map_id, p.family_listed);
END;
$$;

SELECT refresh_map_families(ARRAY(
  SELECT f.id
  FROM map_families f
  INNER JOIN maps m ON m.family_id = f.id
  WHERE NOT f.listed
  GROUP BY f.id
  HAVING count(*) > 1
));
