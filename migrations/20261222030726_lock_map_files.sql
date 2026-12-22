-- `files_locked`: the family's owner decided that nobody but them may publish or link files to it.
-- Staff still can. Only a family with an owner can be locked, and it stops being locked when the
-- owner changes.
ALTER TABLE map_families
  ADD COLUMN files_locked boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT map_families_files_locked_check CHECK (NOT files_locked OR owner_id IS NOT NULL);

-- `lock_files` and `unlock_files` record changes to `files_locked`.
ALTER TABLE map_family_history
  DROP CONSTRAINT map_family_history_kind_check,
  ADD CONSTRAINT map_family_history_kind_check
    CHECK (kind IN ('move_file', 'merge', 'split', 'set_default', 'clear_default',
      'report_status', 'publish', 'unpublish', 'delist', 'relist', 'link', 'unlink', 'set_owner',
      'remove_owner', 'set_credit', 'set_tags', 'lock_files', 'unlock_files'));
