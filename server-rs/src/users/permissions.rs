use std::collections::HashMap;

use crate::graphql::errors::graphql_error;
use async_graphql::dataloader::Loader;
use async_graphql::futures_util::TryStreamExt;
use async_graphql::{Context, Guard, InputObject, SimpleObject};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use typeshare::typeshare;

use crate::users::CurrentUser;

use super::SbUserId;

#[typeshare]
#[derive(Clone, Debug, Deserialize, Serialize, SimpleObject, InputObject, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[graphql(input_name = "SbPermissionsInput")]
pub struct SbPermissions {
    /// The user ID these permissions are for. This is mainly so the client has a key for caching
    /// purposes, and is not generally used elsewhere.
    #[typeshare(skip)]
    pub id: SbUserId,
    pub edit_permissions: bool,
    pub debug: bool,
    #[serde(default)]
    pub use_development_client: bool,
    pub ban_users: bool,
    pub manage_leagues: bool,
    pub manage_maps: bool,
    pub manage_map_pools: bool,
    pub manage_matchmaking: bool,
    pub manage_matchmaking_seasons: bool,
    pub manage_matchmaking_times: bool,
    pub mass_delete_maps: bool,
    pub moderate_chat_channels: bool,
    pub manage_news: bool,
    pub manage_bug_reports: bool,
    pub manage_game_reports: bool,
    pub manage_restricted_names: bool,
    pub manage_signup_codes: bool,
    pub manage_live_streams: bool,
    pub manage_support: bool,
}

/// The `staff_actions.kind` of a permission edit. The Node server's `StaffActionKind` enum in
/// `common/users/staff-actions.ts` holds the full set of kinds, and this value must match its
/// `PermissionEdit` member.
pub const STAFF_ACTION_KIND_PERMISSION_EDIT: &str = "permissionEdit";

/// Returns the permission values of `permissions` as JSON with exactly the keys of the client's
/// `SbPermissions` type: everything but the cache-key `id`.
fn permissions_values_json(permissions: &SbPermissions) -> serde_json::Value {
    let mut value =
        serde_json::to_value(permissions).expect("permissions always serialize to JSON");
    if let Some(object) = value.as_object_mut() {
        object.remove("id");
    }
    value
}

/// Builds the `staff_actions.details` of a permission edit, or returns `None` if no permission
/// value differs between `previous` and `updated`. The `id` field is not a permission and takes no
/// part in the comparison.
pub fn permission_edit_details(
    previous: &SbPermissions,
    updated: &SbPermissions,
) -> Option<serde_json::Value> {
    let previous = permissions_values_json(previous);
    let updated = permissions_values_json(updated);
    if previous == updated {
        None
    } else {
        Some(serde_json::json!({ "previous": previous, "updated": updated }))
    }
}

// TODO(tec27): Generate this with a macro or something?
#[derive(Eq, PartialEq, Copy, Clone)]
pub enum RequiredPermission {
    EditPermissions,
    Debug,
    UseDevelopmentClient,
    BanUsers,
    ManageLeagues,
    ManageMaps,
    ManageMapPools,
    ManageMatchmaking,
    ManageMatchmakingSeasons,
    ManageMatchmakingTimes,
    MassDeleteMaps,
    ModerateChatChannels,
    ManageNews,
    ManageBugReports,
    ManageGameReports,
    ManageRestrictedNames,
    ManageSignupCodes,
    ManageLiveStreams,
    ManageSupport,
}

impl RequiredPermission {
    fn has_permission(&self, permissions: &SbPermissions) -> bool {
        match self {
            Self::EditPermissions => permissions.edit_permissions,
            Self::Debug => permissions.debug,
            Self::UseDevelopmentClient => permissions.use_development_client,
            Self::BanUsers => permissions.ban_users,
            Self::ManageLeagues => permissions.manage_leagues,
            Self::ManageMaps => permissions.manage_maps,
            Self::ManageMapPools => permissions.manage_map_pools,
            Self::ManageMatchmaking => permissions.manage_matchmaking,
            Self::ManageMatchmakingSeasons => permissions.manage_matchmaking_seasons,
            Self::ManageMatchmakingTimes => permissions.manage_matchmaking_times,
            Self::MassDeleteMaps => permissions.mass_delete_maps,
            Self::ModerateChatChannels => permissions.moderate_chat_channels,
            Self::ManageNews => permissions.manage_news,
            Self::ManageBugReports => permissions.manage_bug_reports,
            Self::ManageGameReports => permissions.manage_game_reports,
            Self::ManageRestrictedNames => permissions.manage_restricted_names,
            Self::ManageSignupCodes => permissions.manage_signup_codes,
            Self::ManageLiveStreams => permissions.manage_live_streams,
            Self::ManageSupport => permissions.manage_support,
        }
    }
}

impl Guard for RequiredPermission {
    async fn check(&self, ctx: &Context<'_>) -> async_graphql::Result<()> {
        if let Some(user) = ctx.data::<Option<CurrentUser>>()?
            && self.has_permission(&user.permissions)
        {
            return Ok(());
        }

        Err(graphql_error("FORBIDDEN", "Forbidden"))
    }
}

pub struct PermissionsLoader {
    db: PgPool,
}

impl PermissionsLoader {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }
}

impl Loader<SbUserId> for PermissionsLoader {
    type Value = SbPermissions;
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[SbUserId]) -> Result<HashMap<SbUserId, Self::Value>, Self::Error> {
        Ok(sqlx::query!(
            r#"
                    SELECT user_id as "user_id: SbUserId", edit_permissions, debug, ban_users,
                        manage_leagues, manage_maps, manage_map_pools, manage_matchmaking,
                        manage_matchmaking_seasons, manage_matchmaking_times,
                        mass_delete_maps, moderate_chat_channels,
                        manage_news, manage_bug_reports, manage_game_reports,
                        manage_restricted_names, manage_signup_codes, manage_live_streams,
                        manage_support, use_development_client
                    FROM permissions
                    WHERE user_id = ANY($1)
            "#,
            keys as _,
        )
        .fetch(&self.db)
        .map_ok(|r| {
            (
                r.user_id,
                SbPermissions {
                    id: r.user_id,
                    edit_permissions: r.edit_permissions,
                    debug: r.debug,
                    use_development_client: r.use_development_client,
                    ban_users: r.ban_users,
                    manage_leagues: r.manage_leagues,
                    manage_maps: r.manage_maps,
                    manage_map_pools: r.manage_map_pools,
                    manage_matchmaking: r.manage_matchmaking,
                    manage_matchmaking_seasons: r.manage_matchmaking_seasons,
                    manage_matchmaking_times: r.manage_matchmaking_times,
                    mass_delete_maps: r.mass_delete_maps,
                    moderate_chat_channels: r.moderate_chat_channels,
                    manage_news: r.manage_news,
                    manage_bug_reports: r.manage_bug_reports,
                    manage_game_reports: r.manage_game_reports,
                    manage_restricted_names: r.manage_restricted_names,
                    manage_signup_codes: r.manage_signup_codes,
                    manage_live_streams: r.manage_live_streams,
                    manage_support: r.manage_support,
                },
            )
        })
        .try_collect()
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn permissions(id: i32) -> SbPermissions {
        SbPermissions {
            id: SbUserId(id),
            edit_permissions: false,
            debug: false,
            use_development_client: false,
            ban_users: false,
            manage_leagues: false,
            manage_maps: false,
            manage_map_pools: false,
            manage_matchmaking: false,
            manage_matchmaking_seasons: false,
            manage_matchmaking_times: false,
            mass_delete_maps: false,
            moderate_chat_channels: false,
            manage_news: false,
            manage_bug_reports: false,
            manage_game_reports: false,
            manage_restricted_names: false,
            manage_signup_codes: false,
            manage_live_streams: false,
            manage_support: false,
        }
    }

    #[test]
    fn unchanged_permissions_have_no_details_even_if_ids_differ() {
        assert_eq!(
            permission_edit_details(&permissions(1), &permissions(2)),
            None
        );
    }

    #[test]
    fn details_hold_previous_and_updated_with_client_keys() {
        let previous = permissions(1);
        let mut updated = permissions(1);
        updated.ban_users = true;
        updated.edit_permissions = true;

        let details = permission_edit_details(&previous, &updated).unwrap();
        assert_eq!(
            details,
            serde_json::json!({
                "previous": {
                    "editPermissions": false,
                    "debug": false,
                    "useDevelopmentClient": false,
                    "banUsers": false,
                    "manageLeagues": false,
                    "manageMaps": false,
                    "manageMapPools": false,
                    "manageMatchmaking": false,
                    "manageMatchmakingSeasons": false,
                    "manageMatchmakingTimes": false,
                    "massDeleteMaps": false,
                    "moderateChatChannels": false,
                    "manageNews": false,
                    "manageBugReports": false,
                    "manageGameReports": false,
                    "manageRestrictedNames": false,
                    "manageSignupCodes": false,
                    "manageLiveStreams": false,
                    "manageSupport": false,
                },
                "updated": {
                    "editPermissions": true,
                    "debug": false,
                    "useDevelopmentClient": false,
                    "banUsers": true,
                    "manageLeagues": false,
                    "manageMaps": false,
                    "manageMapPools": false,
                    "manageMatchmaking": false,
                    "manageMatchmakingSeasons": false,
                    "manageMatchmakingTimes": false,
                    "massDeleteMaps": false,
                    "moderateChatChannels": false,
                    "manageNews": false,
                    "manageBugReports": false,
                    "manageGameReports": false,
                    "manageRestrictedNames": false,
                    "manageSignupCodes": false,
                    "manageLiveStreams": false,
                    "manageSupport": false,
                },
            })
        );
    }
}
