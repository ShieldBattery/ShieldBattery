-- `kind_override`: the kind (`melee` or `ums`) a map's owner or staff picked for it, on each of its
-- files that would otherwise be taken for the other kind.
ALTER TABLE maps
  ADD COLUMN kind_override text CHECK (kind_override IN ('melee', 'ums'));

-- A map is UMS if it can't seat two players in melee or uses EUDs, whatever its override says.
-- Otherwise its override decides, and without one, whether it has UMS content. Rows that haven't
-- been parsed for UMS content yet fall back to the slot layout: a computer slot or a fixed race.
ALTER TABLE maps
  ALTER COLUMN kind SET EXPRESSION AS
    (CASE
      WHEN players_melee < 2 OR is_eud THEN 'ums'
      WHEN kind_override IS NOT NULL THEN kind_override
      WHEN COALESCE(ums_content, jsonb_path_exists(lobby_init_data,
        '$.forces[*].players[*] ? (@.computer == true || @.race != "any")'))
      THEN 'ums'
      ELSE 'melee'
    END),
  ALTER COLUMN player_count SET EXPRESSION AS
    (CASE
      WHEN players_melee < 2 OR is_eud OR COALESCE(kind_override = 'ums', ums_content,
        jsonb_path_exists(lobby_init_data,
          '$.forces[*].players[*] ? (@.computer == true || @.race != "any")'))
      THEN CASE WHEN players_ums > 0 THEN players_ums ELSE players_melee END
      ELSE CASE WHEN players_melee > 0 THEN players_melee ELSE players_ums END
    END);

-- `set_kind` records a map's kind being picked.
ALTER TABLE map_family_history
  DROP CONSTRAINT map_family_history_kind_check,
  ADD CONSTRAINT map_family_history_kind_check
    CHECK (kind IN ('move_file', 'merge', 'split', 'set_default', 'clear_default',
      'report_status', 'publish', 'unpublish', 'delist', 'relist', 'link', 'unlink', 'set_owner',
      'remove_owner', 'set_credit', 'set_tags', 'lock_files', 'unlock_files', 'set_kind'));
