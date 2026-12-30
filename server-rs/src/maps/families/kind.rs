//! Which kind a map (family) is: melee or UMS. A file's kind is worked out from its contents, which
//! can only be a guess, so a map's owner and staff can pick it instead. Every file of a map is of
//! the same kind: picking a kind applies to all of them, and a file of the other kind can't join.
//!
//! The pick is stored on the files that were taken for the other kind (`maps.kind_override`). When a
//! map's current file is one of them, its other versions are likely taken for the wrong kind too, so
//! new files take the pick rather than being refused.

use color_eyre::eyre::{self, WrapErr};
use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::maps::SbMapId;
use crate::maps::catalog::MapKind;
use crate::maps::collections::pools;
use crate::maps::families::edit::{FamilyEditError, check_owner};
use crate::maps::families::history::{
    self, Change, HistoryDetails, HistoryEntry, MapFamilyHistoryKind,
};
use crate::maps::families::lock_families;
use crate::users::SbUserId;

/// Which kinds a file can be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileKind {
    kind: MapKind,
    can_be_melee: bool,
    can_be_ums: bool,
}

impl FileKind {
    /// Which kinds a file can be that's of the kind `kind`, going by its player slots for either one
    /// and whether it's an EUD map.
    pub fn new(kind: MapKind, players_melee: i32, players_ums: i32, is_eud: bool) -> Self {
        Self {
            kind,
            can_be_melee: players_melee >= 2 && !is_eud,
            can_be_ums: players_ums > 0,
        }
    }

    /// Whether the file can join a family whose current file is of the kind `current`: it's of that
    /// kind too, or can take it because it was picked for the family.
    fn fits(self, current: MapKind, picked: bool) -> bool {
        self.kind == current
            || (picked
                && match current {
                    MapKind::Melee => self.can_be_melee,
                    MapKind::Ums => self.can_be_ums,
                })
    }
}

/// Whether files of these kinds can all join `family_id`.
pub(crate) async fn all_fit(
    conn: &mut PgConnection,
    files: &[FileKind],
    family_id: Uuid,
) -> eyre::Result<bool> {
    let current = sqlx::query!(
        r#"
            SELECT cur.kind as "kind!", cur.kind_override IS NOT NULL as "picked!"
            FROM map_families f
            INNER JOIN maps cur ON cur.id = f.current_map_id
            WHERE f.id = $1
        "#,
        family_id,
    )
    .fetch_one(&mut *conn)
    .await
    .wrap_err("Failed to load the family's kind")?;
    let kind = MapKind::from_db(&current.kind);
    Ok(files.iter().all(|file| file.fits(kind, current.picked)))
}

/// Whether `file_ids` can all join `family_id`: each is of the kind of the family's current file, or
/// can take the kind picked for that file.
pub(crate) async fn can_join(
    tx: &mut Transaction<'_, Postgres>,
    file_ids: &[SbMapId],
    family_id: Uuid,
) -> eyre::Result<bool> {
    let file_ids: Vec<Uuid> = file_ids.iter().map(|id| id.0).collect();
    let files: Vec<FileKind> = sqlx::query!(
        r#"
            SELECT kind as "kind!", players_melee, players_ums, is_eud
            FROM maps
            WHERE id = ANY($1)
        "#,
        &file_ids,
    )
    .fetch_all(&mut **tx)
    .await
    .wrap_err("Failed to load the kinds of map files")?
    .into_iter()
    .map(|row| {
        FileKind::new(
            MapKind::from_db(&row.kind),
            row.players_melee,
            row.players_ums,
            row.is_eud,
        )
    })
    .collect();
    all_fit(tx, &files, family_id).await
}

/// Gives `file_ids`, which are about to join `family_id`, the kind picked for that family if they're
/// of the other kind. Fails with [`FamilyEditError::KindMismatch`] if one can't join it, and with
/// [`FamilyEditError::LadderMapKind`] if a file that would become UMS is in a current or scheduled
/// ladder map pool.
pub(crate) async fn adopt(
    tx: &mut Transaction<'_, Postgres>,
    file_ids: &[SbMapId],
    family_id: Uuid,
) -> Result<(), FamilyEditError> {
    if !can_join(tx, file_ids, family_id).await? {
        return Err(FamilyEditError::KindMismatch);
    }
    let file_ids: Vec<Uuid> = file_ids.iter().map(|id| id.0).collect();
    let now_ums = sqlx::query_scalar!(
        r#"
            WITH changed AS (
                UPDATE maps m
                SET kind_override = cur.kind_override
                FROM map_families f
                INNER JOIN maps cur ON cur.id = f.current_map_id
                WHERE f.id = $2 AND m.id = ANY($1) AND m.kind <> cur.kind
                RETURNING m.id, m.kind
            )
            SELECT id as "id: SbMapId" FROM changed WHERE kind = 'ums'
        "#,
        &file_ids,
        family_id,
    )
    .fetch_all(&mut **tx)
    .await
    .wrap_err("Failed to give the files their map's kind")?;
    for file_id in now_ums {
        check_not_ladder_map(tx, file_id).await?;
    }
    Ok(())
}

/// Refuses making `file_id` a UMS map while a current or scheduled ladder map pool holds it.
async fn check_not_ladder_map(
    tx: &mut Transaction<'_, Postgres>,
    file_id: SbMapId,
) -> Result<(), FamilyEditError> {
    match pools::ladder_use(tx, file_id).await? {
        Some(matchmaking_type) => Err(FamilyEditError::LadderMapKind(matchmaking_type)),
        None => Ok(()),
    }
}

struct KindFile {
    id: SbMapId,
    kind: String,
    is_current: bool,
    can_be_melee: bool,
    can_be_ums: bool,
}

/// Makes every file of `family_id` a melee or UMS map, as the family's owner or as staff (`staff`).
/// Refused if a file can't be played that way, or when making a map UMS while a current or scheduled
/// ladder map pool holds one of its files.
pub async fn set_kind(
    db: &PgPool,
    family_id: Uuid,
    kind: MapKind,
    actor: SbUserId,
    staff: bool,
) -> Result<(), FamilyEditError> {
    let mut tx = db.begin().await.wrap_err("Failed to start transaction")?;
    lock_families(&mut tx).await?;
    if !staff {
        check_owner(&mut tx, family_id, actor).await?;
    }
    let files = sqlx::query_as!(
        KindFile,
        r#"
            SELECT m.id as "id: SbMapId", m.kind as "kind!",
                m.id = f.current_map_id as "is_current!",
                m.players_melee >= 2 AND NOT m.is_eud as "can_be_melee!",
                m.players_ums > 0 as "can_be_ums!"
            FROM maps m
            INNER JOIN map_families f ON f.id = m.family_id
            WHERE f.id = $1
        "#,
        family_id,
    )
    .fetch_all(&mut *tx)
    .await
    .wrap_err("Failed to load the family's files")?;
    let Some(current) = files.iter().find(|f| f.is_current) else {
        return Err(FamilyEditError::FamilyNotFound);
    };
    let before = MapKind::from_db(&current.kind);
    let changing = || files.iter().filter(|f| MapKind::from_db(&f.kind) != kind);
    if changing().next().is_none() {
        return Ok(());
    }
    match kind {
        MapKind::Melee => {
            if changing().any(|f| !f.can_be_melee) {
                return Err(FamilyEditError::CannotBeMelee);
            }
        }
        MapKind::Ums => {
            if changing().any(|f| !f.can_be_ums) {
                return Err(FamilyEditError::CannotBeUms);
            }
            for file in changing() {
                check_not_ladder_map(&mut tx, file.id).await?;
            }
        }
    }

    // Files that are of the picked kind without an override don't keep one
    sqlx::query!(
        "UPDATE maps SET kind_override = NULL WHERE family_id = $1 AND kind_override IS NOT NULL",
        family_id,
    )
    .execute(&mut *tx)
    .await
    .wrap_err("Failed to clear the kind of the family's files")?;
    sqlx::query!(
        "UPDATE maps SET kind_override = $2 WHERE family_id = $1 AND kind <> $2",
        family_id,
        kind.as_str(),
    )
    .execute(&mut *tx)
    .await
    .wrap_err("Failed to store the kind of the family's files")?;
    history::record(
        &mut tx,
        HistoryEntry {
            kind: MapFamilyHistoryKind::SetKind,
            actor,
            family_id,
            other_family_id: None,
            map_id: None,
            details: HistoryDetails {
                map_kind: Some(Change {
                    before,
                    after: kind,
                }),
                ..Default::default()
            },
        },
    )
    .await?;
    tx.commit().await.wrap_err("Failed to commit the kind")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_join_maps_of_their_own_kind() {
        let melee = FileKind::new(MapKind::Melee, 4, 4, false);
        assert!(melee.fits(MapKind::Melee, false));
        assert!(!melee.fits(MapKind::Ums, false));
    }

    #[test]
    fn files_take_the_kind_picked_for_a_map_if_they_can_be_played_that_way() {
        let ums = FileKind::new(MapKind::Ums, 4, 4, false);
        assert!(ums.fits(MapKind::Melee, true));
        assert!(!FileKind::new(MapKind::Ums, 1, 4, false).fits(MapKind::Melee, true));
        assert!(!FileKind::new(MapKind::Ums, 4, 4, true).fits(MapKind::Melee, true));
        let melee = FileKind::new(MapKind::Melee, 4, 4, false);
        assert!(melee.fits(MapKind::Ums, true));
        assert!(!FileKind::new(MapKind::Melee, 4, 0, false).fits(MapKind::Ums, true));
    }
}
