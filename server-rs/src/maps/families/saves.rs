//! Keeps the saves of a map file together: a newer save of a file that a player uploaded earlier
//! joins the earlier save's map as an unlisted version when they upload it, instead of starting a
//! map of its own. Only the app knows that two files are saves of one, so it names the earlier one. A
//! version saved as another file can't be told that way, so its map is only suggested to the player.

use color_eyre::eyre::{self, WrapErr};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::maps::families::edit::{self, FamilyEditError, MoveBy};
use crate::maps::families::kind::{self, FileKind};
use crate::maps::families::lock_families;
use crate::maps::families::publish::is_publishing_restricted;
use crate::maps::families::uploads::family_uploads;
use crate::maps::similarity::{PublishSuggestion, own_map_suggestions};
use crate::maps::{MapHash, SbMapId};
use crate::users::SbUserId;

/// The family that newer saves of the file with the hash `earlier_save` join when `user` uploads
/// them. There's none unless that file is one of the family's versions that `user` uploaded (an
/// edited copy of someone else's map is a map of its own), and the family's maker isn't someone
/// else. Users who are restricted from publishing can't add to maps, so there's none for them.
async fn family_of_earlier_save(
    conn: &mut PgConnection,
    earlier_save: &MapHash,
    user: SbUserId,
) -> eyre::Result<Option<Uuid>> {
    let earlier = sqlx::query!(
        r#"
            SELECT m.id as "id: SbMapId", m.family_id
            FROM maps m
            INNER JOIN map_families f ON f.id = m.family_id
            WHERE m.hash = $1 AND m.uploaded_by = $2
                AND f.credit IS NULL AND (f.owner_id IS NULL OR f.owner_id = $2)
        "#,
        earlier_save as _,
        user as _,
    )
    .fetch_optional(&mut *conn)
    .await
    .wrap_err("Failed to load the earlier save of a map file")?;
    let Some(earlier) = earlier else {
        return Ok(None);
    };
    let is_version = family_uploads(&mut *conn, earlier.family_id)
        .await?
        .versions_of(user)
        .any(|id| id == earlier.id);
    if !is_version || is_publishing_restricted(conn, user).await? {
        return Ok(None);
    }
    Ok(Some(earlier.family_id))
}

/// The family that a new save would join if `user` uploaded it, given the hash of the file's earlier
/// save and what kind of map the new one is (see [`join_earlier_save`]).
pub async fn family_for_new_save(
    db: &PgPool,
    earlier_save: &MapHash,
    new_save: FileKind,
    user: SbUserId,
) -> eyre::Result<Option<Uuid>> {
    let mut conn = db
        .acquire()
        .await
        .wrap_err("Failed to acquire connection")?;
    let Some(family_id) = family_of_earlier_save(&mut conn, earlier_save, user).await? else {
        return Ok(None);
    };
    Ok(kind::all_fit(&mut conn, &[new_save], family_id)
        .await?
        .then_some(family_id))
}

/// Moves a file that `user` just uploaded into the map of the file's earlier save, if it's a map
/// that newer saves join (see [`family_of_earlier_save`]) and of the same kind as the file. Only an
/// unlisted file that `user` was the first to upload and that's alone in its family moves: one with
/// the same scenario as another map's file belongs with that map. Returns whether it moved.
pub async fn join_earlier_save(
    db: &PgPool,
    file_id: SbMapId,
    earlier_save: &MapHash,
    user: SbUserId,
) -> eyre::Result<bool> {
    let mut tx = db.begin().await.wrap_err("Failed to start transaction")?;
    lock_families(&mut tx).await?;
    let Some(family_id) = family_of_earlier_save(&mut tx, earlier_save, user).await? else {
        return Ok(false);
    };
    let movable = sqlx::query_scalar!(
        r#"
            SELECT EXISTS (
                SELECT 1
                FROM maps m
                INNER JOIN map_families f ON f.id = m.family_id
                WHERE m.id = $1 AND m.uploaded_by = $2 AND NOT m.listed AND m.family_id <> $3
                    AND f.owner_id IS NULL AND f.credit IS NULL
                    AND NOT EXISTS (
                        SELECT 1 FROM maps o WHERE o.family_id = m.family_id AND o.id <> m.id
                    )
            ) as "movable!"
        "#,
        file_id as _,
        user as _,
        family_id,
    )
    .fetch_one(&mut *tx)
    .await
    .wrap_err("Failed to check whether a new save can move")?;
    if !movable {
        return Ok(false);
    }
    match edit::move_file(&mut tx, file_id, family_id, user, MoveBy::Publisher).await {
        Ok(_) => {}
        Err(FamilyEditError::KindMismatch) => return Ok(false),
        Err(e) => return Err(eyre::eyre!(e).wrap_err("Failed to move a new save")),
    }
    tx.commit()
        .await
        .wrap_err("Failed to commit joining a new save")?;
    Ok(true)
}

/// The map to suggest to `user` as the one that `file_id` is a new version of, going by their earlier
/// uploads (see [`own_map_suggestions`]). Only for a file they were the first to upload and could add
/// to that map: it's unlisted and alone in a map without a maker, and they aren't restricted from
/// publishing.
pub async fn suggested_map(
    db: &PgPool,
    file_id: SbMapId,
    user: SbUserId,
) -> eyre::Result<Option<PublishSuggestion>> {
    let mut conn = db
        .acquire()
        .await
        .wrap_err("Failed to acquire connection")?;
    let addable = sqlx::query_scalar!(
        r#"
            SELECT EXISTS (
                SELECT 1
                FROM maps m
                INNER JOIN map_families f ON f.id = m.family_id
                WHERE m.id = $1 AND m.uploaded_by = $2 AND NOT m.listed
                    AND f.owner_id IS NULL AND f.credit IS NULL
                    AND NOT EXISTS (
                        SELECT 1 FROM maps o WHERE o.family_id = m.family_id AND o.id <> m.id
                    )
            ) as "addable!"
        "#,
        file_id as _,
        user as _,
    )
    .fetch_one(&mut *conn)
    .await
    .wrap_err("Failed to check whether a file could be added to another map")?;
    if !addable || is_publishing_restricted(&mut conn, user).await? {
        return Ok(None);
    }
    for suggestion in own_map_suggestions(&mut conn, file_id, user).await? {
        if kind::can_join(&mut conn, &[file_id], suggestion.family_id).await? {
            return Ok(Some(suggestion));
        }
    }
    Ok(None)
}
