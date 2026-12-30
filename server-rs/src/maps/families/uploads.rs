//! Whose a map's versions are. A map can't be claimed before one of its files is listed, so while
//! nobody owns it, the players who were the first to upload its files stand in for an owner: they
//! can add their own files to it, and one who has uploaded several of them keeps its unlisted files
//! from being published by anyone else.

use std::collections::HashMap;
use std::sync::Arc;

use async_graphql::Result;
use async_graphql::dataloader::Loader;
use color_eyre::eyre::{self, WrapErr};
use sqlx::{PgExecutor, PgPool};
use uuid::Uuid;

use crate::maps::SbMapId;
use crate::users::SbUserId;

/// How many of a map's versions make its unlisted files their uploader's to publish. With fewer, a
/// file is just one that several players happen to have.
const MIN_VERSIONS_TO_KEEP: usize = 2;

/// A file of a family, and who first uploaded it (if that's known).
#[derive(Debug, Clone)]
struct FamilyUpload {
    id: SbMapId,
    uploaded_by: Option<SbUserId>,
    chk_hash: Option<Vec<u8>>,
}

/// Every file of one family, the first one the server saw first.
#[derive(Debug, Clone, Default)]
pub struct FamilyUploads(Vec<FamilyUpload>);

impl FamilyUploads {
    /// The files of the family that are `user`'s versions: the ones they were the first to upload.
    /// A file with the same scenario as one of the family's joins it by itself, whoever uploads it,
    /// so a copy of a version someone else uploaded earlier isn't a version of `user`'s.
    pub fn versions_of(&self, user: SbUserId) -> impl Iterator<Item = SbMapId> {
        self.versions()
            .filter(move |&(_, uploader)| uploader == user)
            .map(|(id, _)| id)
    }

    pub fn has_version_of(&self, user: SbUserId) -> bool {
        self.versions_of(user).next().is_some()
    }

    /// Whether the family's unlisted files are only for others to publish or move, while nobody
    /// owns the family: someone uploaded several of its versions, and `user` didn't.
    pub fn kept_from(&self, user: SbUserId) -> bool {
        let mut counts: HashMap<SbUserId, usize> = HashMap::new();
        for (_, uploader) in self.versions() {
            *counts.entry(uploader).or_default() += 1;
        }
        let keeps = |count: usize| count >= MIN_VERSIONS_TO_KEEP;
        counts.values().any(|&count| keeps(count))
            && !counts.get(&user).is_some_and(|&count| keeps(count))
    }

    /// The family's versions whose uploader is known, with that uploader.
    fn versions(&self) -> impl Iterator<Item = (SbMapId, SbUserId)> {
        let mut first_uploaders: HashMap<&[u8], Option<SbUserId>> = HashMap::new();
        self.0.iter().filter_map(move |file| {
            let first = match file.chk_hash.as_deref() {
                Some(hash) => *first_uploaders.entry(hash).or_insert(file.uploaded_by),
                None => file.uploaded_by,
            };
            file.uploaded_by
                .filter(|_| first == file.uploaded_by)
                .map(|uploader| (file.id, uploader))
        })
    }
}

/// Reads who uploaded the files of each of `family_ids`.
pub(crate) async fn load_uploads(
    db: impl PgExecutor<'_>,
    family_ids: &[Uuid],
) -> eyre::Result<HashMap<Uuid, FamilyUploads>> {
    let rows = sqlx::query!(
        r#"
            SELECT m.family_id, m.id as "id: SbMapId", m.uploaded_by as "uploaded_by: SbUserId",
                a.chk_hash as "chk_hash?"
            FROM maps m
            LEFT JOIN map_analysis a ON a.map_id = m.id
            WHERE m.family_id = ANY($1)
            ORDER BY m.first_seen_at, m.id
        "#,
        family_ids,
    )
    .fetch_all(db)
    .await
    .wrap_err("Failed to load who uploaded the files of families")?;
    let mut uploads: HashMap<Uuid, FamilyUploads> = HashMap::new();
    for row in rows {
        uploads
            .entry(row.family_id)
            .or_default()
            .0
            .push(FamilyUpload {
                id: row.id,
                uploaded_by: row.uploaded_by,
                chk_hash: row.chk_hash,
            });
    }
    Ok(uploads)
}

/// Reads who uploaded the files of `family_id`.
pub(crate) async fn family_uploads(
    db: impl PgExecutor<'_>,
    family_id: Uuid,
) -> eyre::Result<FamilyUploads> {
    Ok(load_uploads(db, &[family_id])
        .await?
        .remove(&family_id)
        .unwrap_or_default())
}

/// Loads who uploaded the files of families, by family id.
pub struct FamilyUploadsLoader {
    db: PgPool,
}

impl FamilyUploadsLoader {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }
}

impl Loader<Uuid> for FamilyUploadsLoader {
    type Value = Arc<FamilyUploads>;
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[Uuid]) -> Result<HashMap<Uuid, Arc<FamilyUploads>>> {
        Ok(load_uploads(&self.db, keys)
            .await?
            .into_iter()
            .map(|(id, uploads)| (id, Arc::new(uploads)))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: SbUserId = SbUserId(1);
    const SOMEONE: SbUserId = SbUserId(2);

    fn id(n: u128) -> SbMapId {
        SbMapId(Uuid::from_u128(n))
    }

    /// Builds a family of files uploaded in order, each by a user and with a scenario.
    fn family(files: &[(Option<SbUserId>, Option<&str>)]) -> FamilyUploads {
        FamilyUploads(
            (1..)
                .zip(files)
                .map(|(n, &(uploaded_by, scenario))| FamilyUpload {
                    id: id(n),
                    uploaded_by,
                    chk_hash: scenario.map(|s| s.as_bytes().to_vec()),
                })
                .collect(),
        )
    }

    fn versions(family: &FamilyUploads, user: SbUserId) -> Vec<SbMapId> {
        family.versions_of(user).collect()
    }

    #[test]
    fn a_copy_of_someone_elses_version_is_nobodys() {
        let family = family(&[
            (Some(SOMEONE), Some("v1")),
            (Some(ME), Some("v1")),
            (Some(ME), Some("v2")),
            (None, Some("v3")),
            (Some(ME), Some("v3")),
        ]);
        assert_eq!(versions(&family, ME), vec![id(3)]);
        assert_eq!(versions(&family, SOMEONE), vec![id(1)]);
    }

    #[test]
    fn going_back_to_an_earlier_scenario_makes_another_version() {
        let family = family(&[
            (Some(ME), Some("v1")),
            (Some(ME), Some("v2")),
            (Some(ME), Some("v1")),
        ]);
        assert_eq!(versions(&family, ME), vec![id(1), id(2), id(3)]);
    }

    #[test]
    fn files_whose_scenario_is_unknown_are_versions_of_their_own() {
        let family = family(&[(Some(SOMEONE), None), (Some(ME), None)]);
        assert_eq!(versions(&family, ME), vec![id(2)]);
        assert_eq!(versions(&family, SOMEONE), vec![id(1)]);
    }

    #[test]
    fn only_several_versions_keep_others_out() {
        assert!(!FamilyUploads::default().kept_from(ME));
        assert!(!family(&[(Some(SOMEONE), Some("v1"))]).kept_from(ME));
        let one_each = family(&[(Some(SOMEONE), Some("v1")), (Some(ME), Some("v2"))]);
        assert!(!one_each.kept_from(ME));
        assert!(!one_each.kept_from(SOMEONE));

        let theirs = family(&[
            (Some(SOMEONE), Some("v1")),
            (Some(SOMEONE), Some("v2")),
            (Some(ME), Some("v3")),
        ]);
        assert!(theirs.kept_from(ME));
        assert!(!theirs.kept_from(SOMEONE));

        let both = family(&[
            (Some(SOMEONE), Some("v1")),
            (Some(SOMEONE), Some("v2")),
            (Some(ME), Some("v3")),
            (Some(ME), Some("v4")),
        ]);
        assert!(!both.kept_from(ME));
        assert!(!both.kept_from(SOMEONE));
    }

    #[test]
    fn copies_dont_let_their_uploader_in() {
        let copied = family(&[
            (Some(SOMEONE), Some("v1")),
            (Some(SOMEONE), Some("v2")),
            (Some(ME), Some("v1")),
            (Some(ME), Some("v2")),
        ]);
        assert!(copied.kept_from(ME));
        assert!(!copied.kept_from(SOMEONE));
    }

    #[test]
    fn files_nobody_is_known_to_have_uploaded_keep_nobody_out() {
        let family = family(&[(None, Some("v1")), (None, Some("v2")), (None, None)]);
        assert!(!family.kept_from(ME));
    }
}
