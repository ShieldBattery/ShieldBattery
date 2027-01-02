use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use async_graphql::dataloader::{DataLoader, Loader};
use async_graphql::{
    ComplexObject, Context, Guard, InputObject, Object, Result, SchemaBuilder, SimpleObject,
};
use axum::extract::{FromRequestParts, OptionalFromRequestParts};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::{Extension, RequestPartsExt};
use axum_client_ip::ClientIp;
use axum_extra::{TypedHeader, headers::UserAgent};
use chrono::serde::{ts_milliseconds, ts_milliseconds_option};
use chrono::{DateTime, Utc};
use color_eyre::eyre;
use color_eyre::eyre::WrapErr;
use deadpool_redis::redis::AsyncCommands;
use ipnetwork::IpNetwork;
use names::{
    NameChecker, NameRestriction, RestrictedNameKind, RestrictedNameReason,
    create_case_insensitive_regex, validate_display_name_format,
};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;
use sqlx::{PgPool, QueryBuilder};
use tracing::{error, warn};
use typeshare::typeshare;

use crate::email::{
    EmailChangeData, EmailVerificationData, LoginNameChangeData, MailgunClient, MailgunMessage,
    MailgunTemplate, PasswordChangeData,
};
use crate::file_store::FileStore;
use crate::graphql::errors::graphql_error;
use crate::graphql::schema_builder::SchemaBuilderModule;
use crate::maps::search::{MapFilter, MapLens, MapSort};
use crate::maps::{
    DEFAULT_RECENT_MAPS, FavoriteMapConnection, MapCollection, MapLibraryConnection,
    MapRecommendation, RecentMap, load_favorite_maps, load_map_library, load_map_recommendation,
    load_recent_maps, viewer_collections,
};
use crate::random_code::gen_random_code;
use crate::redis::RedisPool;
use crate::sessions::SbSession;
use crate::state::AppState;
use crate::telemetry::spawn_with_tracing;
use crate::twitch::{LiveStream, LiveStreamLoader, TwitchChannel, TwitchChannelLoader};
use crate::users::auth::{get_stored_credentials, hash_password, validate_credentials};
use crate::users::permissions::{
    PermissionsLoader, RequiredPermission, STAFF_ACTION_KIND_PERMISSION_EDIT, SbPermissions,
    permission_edit_details,
};

mod auth;
pub mod names;
pub mod permissions;
mod user_id;

pub use user_id::SbUserId;

const LOGIN_NAME_CHANGE_COOLDOWN: chrono::Duration = chrono::Duration::days(30);
const DISPLAY_NAME_CHANGE_COOLDOWN: chrono::Duration = chrono::Duration::days(60);

pub struct UsersModule {
    db_pool: PgPool,
    redis_pool: RedisPool,
    file_store: FileStore,
}

impl UsersModule {
    pub fn new(db_pool: PgPool, redis_pool: RedisPool, file_store: FileStore) -> Self {
        Self {
            db_pool,
            redis_pool,
            file_store,
        }
    }
}

impl SchemaBuilderModule for UsersModule {
    fn apply<Q, M, S>(&self, builder: SchemaBuilder<Q, M, S>) -> SchemaBuilder<Q, M, S> {
        builder
            .data(DataLoader::new(
                UsersLoader::new(self.db_pool.clone(), self.file_store.clone()),
                tokio::spawn,
            ))
            .data(DataLoader::new(
                PermissionsLoader::new(self.db_pool.clone()),
                tokio::spawn,
            ))
            .data(DataLoader::new(
                CommendCountLoader::new(self.db_pool.clone()),
                tokio::spawn,
            ))
            .data(CurrentUserRepo::new(
                self.db_pool.clone(),
                self.redis_pool.clone(),
                self.file_store.clone(),
            ))
    }
}

#[derive(SimpleObject, Clone, Debug)]
#[graphql(complex)]
pub struct SbUser {
    pub id: SbUserId,
    /// The user's display name (may differ from their login name).
    pub name: String,
    /// A fully-qualified URL to the user's uploaded avatar, or null if they haven't uploaded one.
    pub avatar_url: Option<String>,
}

#[ComplexObject]
impl SbUser {
    #[graphql(guard = RequiredPermission::EditPermissions.or(IsCurrentUser::guard(self.id)))]
    async fn permissions(&self, ctx: &Context<'_>) -> Result<SbPermissions> {
        ctx.data::<DataLoader<PermissionsLoader>>()?
            .load_one(self.id)
            .await?
            .ok_or(graphql_error("NOT_FOUND", "User not found"))
    }

    /// The Twitch channel this user has linked, if any (shown on their profile).
    async fn twitch_channel(&self, ctx: &Context<'_>) -> Result<Option<TwitchChannel>> {
        ctx.data::<DataLoader<TwitchChannelLoader>>()?
            .load_one(self.id)
            .await
    }

    /// This user's current Twitch stream, if they are live right now.
    async fn live_stream(&self, ctx: &Context<'_>) -> Result<Option<LiveStream>> {
        ctx.data::<DataLoader<LiveStreamLoader>>()?
            .load_one(self.id)
            .await
    }

    /// How many commends this user has received from other players, all time.
    async fn commend_count(&self, ctx: &Context<'_>) -> Result<i32> {
        Ok(ctx
            .data::<DataLoader<CommendCountLoader>>()?
            .load_one(self.id)
            .await?
            .unwrap_or(0))
    }
}

/// Adds one to `user_id`'s received-commend count, returning the new count. Runs on the caller's
/// connection so it commits (or rolls back) together with the commend it counts.
pub(crate) async fn increment_commend_count(
    conn: &mut sqlx::PgConnection,
    user_id: SbUserId,
) -> eyre::Result<i32> {
    sqlx::query_scalar!(
        r#"
            UPDATE users
            SET commend_count = commend_count + 1
            WHERE id = $1
            RETURNING commend_count
        "#,
        user_id.0,
    )
    .fetch_one(conn)
    .await
    .wrap_err("Failed to increment commend count")
}

/// Batches `SbUser.commendCount` so a list of users reads the column in one query. The count is kept
/// on the users row (see [`increment_commend_count`]) rather than on `SbUser` itself, since
/// `SbUser`s are also built from the cached `CurrentUser`, which would go stale.
pub struct CommendCountLoader {
    db: PgPool,
}

impl CommendCountLoader {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }
}

impl Loader<SbUserId> for CommendCountLoader {
    type Value = i32;
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[SbUserId]) -> Result<HashMap<SbUserId, i32>, Self::Error> {
        let rows = sqlx::query!(
            r#"SELECT id as "id: SbUserId", commend_count FROM users WHERE id = ANY($1)"#,
            keys as _,
        )
        .fetch_all(&self.db)
        .await?;

        Ok(rows
            .into_iter()
            .map(|row| (row.id, row.commend_count))
            .collect())
    }
}

impl From<CurrentUser> for SbUser {
    fn from(value: CurrentUser) -> Self {
        Self {
            id: value.id,
            name: value.name,
            avatar_url: value.avatar_url,
        }
    }
}

pub struct IsCurrentUser(SbUserId);

impl IsCurrentUser {
    fn guard(checked_user_id: SbUserId) -> Self {
        Self(checked_user_id)
    }
}

impl Guard for IsCurrentUser {
    async fn check(&self, ctx: &Context<'_>) -> Result<()> {
        if let Some(user) = ctx.data::<Option<CurrentUser>>()?
            && user.id == self.0
        {
            return Ok(());
        }

        Err(graphql_error("FORBIDDEN", "Forbidden"))
    }
}

#[derive(SimpleObject, Clone, Debug)]
#[graphql(complex)]
pub struct CurrentUser {
    pub id: SbUserId,
    /// The user's display name (may differ from their login name).
    pub name: String,
    /// The name the user logs in with (may differ from their display name).
    pub login_name: String,
    pub email: String,
    pub email_verified: bool,
    pub accepted_privacy_version: i32,
    pub accepted_terms_version: i32,
    pub accepted_use_policy_version: i32,
    pub accepted_rules_version: i32,
    pub locale: Option<String>,
    /// When the user last changed their login name (for rate limiting display)
    pub last_login_name_change: Option<DateTime<Utc>>,
    /// When the user last changed their display name (for rate limiting display)
    pub last_name_change: Option<DateTime<Utc>>,
    /// Number of display name change tokens available
    pub name_change_tokens: i32,
    /// A fully-qualified URL to the user's uploaded avatar, or null if they haven't uploaded one.
    pub avatar_url: Option<String>,

    pub permissions: SbPermissions,
}

#[ComplexObject]
impl CurrentUser {
    async fn can_change_display_name(&self, _ctx: &Context<'_>) -> Result<bool> {
        // User can change if they have tokens
        if self.name_change_tokens > 0 {
            return Ok(true);
        }

        // Or if they're not on cooldown
        if let Some(last_change) = self.last_name_change {
            let time_since_change = Utc::now() - last_change;
            Ok(time_since_change >= DISPLAY_NAME_CHANGE_COOLDOWN)
        } else {
            Ok(true) // Never changed before
        }
    }

    async fn next_display_name_change_allowed_at(
        &self,
        ctx: &Context<'_>,
    ) -> Result<Option<DateTime<Utc>>> {
        if self.can_change_display_name(ctx).await? {
            return Ok(None);
        }

        Ok(self
            .last_name_change
            .map(|t| t + DISPLAY_NAME_CHANGE_COOLDOWN))
    }

    /// The maps in this user's library (the maps they uploaded), listed or not, one per family. A
    /// map is found by any of its files in the library, and shown as the one of them that was added
    /// last; with a filter or search, as the last added one that matches. With `everyFile`, each
    /// file is listed on its own instead. Takes the same arguments as `maps`; `NEWEST` sorts by when
    /// the file shown was added.
    async fn map_library(
        &self,
        ctx: &Context<'_>,
        #[graphql(default)] every_file: bool,
        filter: Option<MapFilter>,
        sort: Option<MapSort>,
        after: Option<String>,
        first: Option<i32>,
    ) -> Result<MapLibraryConnection> {
        load_map_library(ctx, self.id, every_file, filter, sort, after, first).await
    }

    /// The maps this user has favorited, listed or not. Takes the same arguments as `maps`;
    /// `NEWEST` sorts by when each map was favorited.
    async fn favorite_maps(
        &self,
        ctx: &Context<'_>,
        filter: Option<MapFilter>,
        sort: Option<MapSort>,
        after: Option<String>,
        first: Option<i32>,
    ) -> Result<FavoriteMapConnection> {
        load_favorite_maps(ctx, self.id, filter, sort, after, first).await
    }

    /// This user's own list of collections: their Starred collection (made now if they have
    /// none), then their own collections, most recently changed first, then the collections they
    /// saved and can still see, most recently saved first.
    async fn map_collections(&self, ctx: &Context<'_>) -> Result<Vec<MapCollection>> {
        viewer_collections(ctx, self.id).await
    }

    /// The different maps this user played in their most recent games (of any kind, canceled
    /// games aside), the most recently played first; `first` of them (at most 12). Includes maps
    /// that aren't listed, except where every file of the map the user played was delisted by
    /// staff. `lens` keeps, for `MELEE` or `UMS`, only the maps whose current file is of that kind.
    async fn recent_maps(
        &self,
        ctx: &Context<'_>,
        #[graphql(default_with = "DEFAULT_RECENT_MAPS")] first: i32,
        #[graphql(default)] lens: MapLens,
    ) -> Result<Vec<RecentMap>> {
        load_recent_maps(ctx, self.id, first, lens).await
    }

    /// Maps for this user to try, from the tags of a map fitting `lens` they played in lobbies in
    /// the last 28 days: listed maps of that map's kind (for a melee map, also with as many
    /// players) sharing a tag with it, that the user hasn't played in the last 90 days. Null when
    /// none of the 5 maps they played most in lobbies gives at least 4.
    async fn map_recommendation(
        &self,
        ctx: &Context<'_>,
        #[graphql(default)] lens: MapLens,
    ) -> Result<Option<MapRecommendation>> {
        load_map_recommendation(ctx, self.id, lens).await
    }
}

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = (StatusCode, &'static str);

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> std::result::Result<Self, Self::Rejection> {
        let Extension(session): Extension<SbSession> = parts
            .extract()
            .await
            .map_err(|_| (StatusCode::UNAUTHORIZED, "Unauthorized"))?;
        let SbSession::Authenticated(session) = session else {
            return Err((StatusCode::UNAUTHORIZED, "Unauthorized"));
        };

        state
            .current_user_repo
            .load_cached_user(session.user_id, Default::default())
            .await
            .map_err(|e| {
                error!("Failed to load cached user: {e:?}");
                (StatusCode::INTERNAL_SERVER_ERROR, "Internal Server Error")
            })
    }
}

impl OptionalFromRequestParts<AppState> for CurrentUser {
    type Rejection = (StatusCode, &'static str);

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Option<Self>, Self::Rejection> {
        let Ok(Extension(SbSession::Authenticated(session))) = parts.extract().await else {
            return Ok(None);
        };

        Ok(state
            .current_user_repo
            .load_cached_user(session.user_id, Default::default())
            .await
            .ok())
    }
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum PublishedUserMessage {
    #[serde(rename_all = "camelCase")]
    PermissionsChanged {
        user_id: SbUserId,
        permissions: SbPermissions,
    },

    #[serde(rename_all = "camelCase")]
    EmailChanged { user_id: SbUserId, email: String },

    #[serde(rename_all = "camelCase")]
    DisplayNameChanged { user_id: SbUserId, name: String },
}

#[derive(SimpleObject, sqlx::FromRow)]
#[graphql(complex)]
pub struct LoginNameAuditEntry {
    pub id: uuid::Uuid,
    pub user_id: SbUserId,
    pub old_login_name: String,
    pub new_login_name: String,
    pub changed_at: DateTime<Utc>,
    #[graphql(skip)]
    pub changed_by_user_id: Option<SbUserId>,
    pub change_reason: Option<String>,
    #[graphql(skip)]
    pub ip_address: Option<IpNetwork>,
    pub user_agent: Option<String>,
    pub session_id: Option<String>,
}

#[ComplexObject]
impl LoginNameAuditEntry {
    async fn changed_by_user(&self, ctx: &Context<'_>) -> Result<Option<SbUser>> {
        if let Some(user_id) = self.changed_by_user_id {
            ctx.data::<DataLoader<UsersLoader>>()?
                .load_one(user_id)
                .await
        } else {
            Ok(None)
        }
    }

    async fn ip_address(&self, _ctx: &Context<'_>) -> Result<Option<String>> {
        Ok(self.ip_address.map(|ip| ip.to_string()))
    }
}

#[derive(SimpleObject, sqlx::FromRow)]
#[graphql(complex)]
pub struct DisplayNameAuditEntry {
    pub id: uuid::Uuid,
    pub user_id: SbUserId,
    pub old_name: String,
    pub new_name: String,
    pub changed_at: DateTime<Utc>,
    #[graphql(skip)]
    pub changed_by_user_id: Option<SbUserId>,
    pub change_reason: Option<String>,
    #[graphql(skip)]
    pub ip_address: Option<IpNetwork>,
    pub user_agent: Option<String>,
    pub session_id: Option<String>,
    pub used_token: bool,
}

#[ComplexObject]
impl DisplayNameAuditEntry {
    async fn changed_by_user(&self, ctx: &Context<'_>) -> Result<Option<SbUser>> {
        if let Some(user_id) = self.changed_by_user_id {
            ctx.data::<DataLoader<UsersLoader>>()?
                .load_one(user_id)
                .await
        } else {
            Ok(None)
        }
    }

    async fn ip_address(&self, _ctx: &Context<'_>) -> Result<Option<String>> {
        Ok(self.ip_address.map(|ip| ip.to_string()))
    }
}

#[derive(Default)]
pub struct UsersQuery;

#[Object]
impl UsersQuery {
    async fn user(&self, ctx: &Context<'_>, id: SbUserId) -> Result<Option<SbUser>> {
        ctx.data::<DataLoader<UsersLoader>>()?.load_one(id).await
    }

    async fn user_by_display_name(
        &self,
        ctx: &Context<'_>,
        name: String,
    ) -> Result<Option<SbUser>> {
        ctx.data::<DataLoader<UsersLoader>>()?.load_one(name).await
    }

    async fn current_user(&self, ctx: &Context<'_>) -> Result<Option<CurrentUser>> {
        Ok(ctx.data::<Option<CurrentUser>>()?.clone())
    }

    #[graphql(guard = RequiredPermission::ManageRestrictedNames)]
    async fn restricted_names(&self, ctx: &Context<'_>) -> Result<Vec<NameRestriction>> {
        let restrictions = ctx.data::<NameChecker>()?.get_all_restrictions().await?;
        Ok(restrictions)
    }

    #[graphql(guard = RequiredPermission::BanUsers)]
    async fn user_login_name_audit_history(
        &self,
        ctx: &Context<'_>,
        user_id: SbUserId,
        limit: Option<i32>,
        offset: Option<i32>,
    ) -> Result<Vec<LoginNameAuditEntry>> {
        let limit = limit.unwrap_or(50).min(100);
        let offset = offset.unwrap_or(0);

        let entries = sqlx::query_as!(
            LoginNameAuditEntry,
            r#"
            SELECT
                id,
                user_id as "user_id: SbUserId",
                old_login_name,
                new_login_name,
                changed_at,
                changed_by_user_id as "changed_by_user_id: _",
                change_reason,
                ip_address,
                user_agent,
                session_id
            FROM user_login_name_audit
            WHERE user_id = $1
            ORDER BY changed_at DESC
            LIMIT $2
            OFFSET $3
            "#,
            user_id as _,
            limit as i64,
            offset as i64,
        )
        .fetch_all(ctx.data::<PgPool>()?)
        .await?;

        Ok(entries)
    }

    #[graphql(guard = RequiredPermission::BanUsers)]
    async fn user_display_name_audit_history(
        &self,
        ctx: &Context<'_>,
        user_id: SbUserId,
        limit: Option<i32>,
        offset: Option<i32>,
    ) -> Result<Vec<DisplayNameAuditEntry>> {
        let limit = limit.unwrap_or(50).min(100);
        let offset = offset.unwrap_or(0);

        let entries = sqlx::query_as!(
            DisplayNameAuditEntry,
            r#"
            SELECT
                id,
                user_id as "user_id: SbUserId",
                old_name,
                new_name,
                changed_at,
                changed_by_user_id as "changed_by_user_id: _",
                change_reason,
                ip_address,
                user_agent,
                session_id,
                used_token
            FROM user_display_name_audit
            WHERE user_id = $1
            ORDER BY changed_at DESC
            LIMIT $2
            OFFSET $3
            "#,
            user_id as _,
            limit as i64,
            offset as i64,
        )
        .fetch_all(ctx.data::<PgPool>()?)
        .await?;

        Ok(entries)
    }

    #[graphql(guard = RequiredPermission::ManageSignupCodes)]
    async fn signup_codes(
        &self,
        ctx: &Context<'_>,
        include_exhausted: Option<bool>,
    ) -> Result<Vec<SignupCode>> {
        let include_exhausted = include_exhausted.unwrap_or(false);

        let codes = if include_exhausted {
            sqlx::query_as!(
                SignupCode,
                r#"
                SELECT id, code, created_at, created_by as "created_by: _", expires_at, max_uses,
                    uses, exhausted, notes
                FROM user_signup_codes
                ORDER BY expires_at DESC
                -- Protective bound: this is admin-gated but has no pagination, so cap the
                -- result set rather than returning it unbounded.
                LIMIT 200
                "#
            )
            .fetch_all(ctx.data::<PgPool>()?)
            .await?
        } else {
            sqlx::query_as!(
                SignupCode,
                r#"
                SELECT id, code, created_at, created_by as "created_by: _", expires_at, max_uses,
                    uses, exhausted, notes
                FROM user_signup_codes
                WHERE NOT exhausted
                ORDER BY expires_at DESC
                -- Protective bound: this is admin-gated but has no pagination, so cap the
                -- result set rather than returning it unbounded.
                LIMIT 200
                "#
            )
            .fetch_all(ctx.data::<PgPool>()?)
            .await?
        };

        Ok(codes)
    }
}

#[derive(Default)]
pub struct UsersMutation;

#[Object]
impl UsersMutation {
    async fn user_update_current(
        &self,
        ctx: &Context<'_>,
        #[graphql(secret)] current_password: String,
        changes: UpdateCurrentUserChanges,
    ) -> Result<CurrentUser> {
        let Some(user) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };

        let current_password: SecretString = current_password.into();
        let stored_credentials = get_stored_credentials(user.id, ctx.data::<PgPool>()?)
            .await
            .wrap_err("Failed to get stored credentials")?;
        let credentials_valid = validate_credentials(current_password, stored_credentials)
            .await
            .wrap_err("Failed to validate credentials")?;
        if !credentials_valid {
            return Err(graphql_error("INVALID_PASSWORD", "Invalid password"));
        }

        // TODO(tec27): Move this code out of the mutation impl and put it somewhere it's more
        // easily testable
        let mut emails = Vec::new();
        let mut published_messages = Vec::new();

        let update_password_query = changes.new_password.map(|new_password| {
            emails.push(MailgunMessage {
                to: user.email.clone(),
                template: MailgunTemplate::PasswordChange(PasswordChangeData {
                    username: user.name.clone(),
                }),
                locale: user.locale.clone(),
            });

            async move {
                let hash = hash_password(new_password.into())
                    .await
                    .wrap_err("Failed to hash password")?;
                Result::<_, eyre::Error>::Ok(sqlx::query!(
                    r#"UPDATE users_private SET password = $1 WHERE user_id = $2"#,
                    hash.expose_secret(),
                    user.id.0
                ))
            }
        });

        let mut query = QueryBuilder::new("UPDATE users SET ");
        let mut email_verification = None;
        let mut has_update = false;
        {
            let mut query = query.separated(", ");

            // Handle login name changes
            if let Some(new_login_name) = changes.login_name.clone()
                && new_login_name != user.login_name
            {
                // Login names share the display name format.
                if validate_display_name_format(&new_login_name).is_err() {
                    return Err(graphql_error(
                        "INVALID_LOGIN_NAME",
                        "Login name contains invalid characters",
                    ));
                }

                // Check rate limit
                if let Some(last_change) = user.last_login_name_change {
                    let time_since_change = Utc::now() - last_change;
                    if time_since_change < LOGIN_NAME_CHANGE_COOLDOWN {
                        let time_remaining = LOGIN_NAME_CHANGE_COOLDOWN - time_since_change;
                        let days_remaining = time_remaining.num_days();
                        return Err(graphql_error(
                            "RATE_LIMITED",
                            format!(
                                "Login name can only be changed once every {} days. {} days remaining.",
                                LOGIN_NAME_CHANGE_COOLDOWN.num_days(),
                                days_remaining
                            ),
                        ));
                    }
                }

                // Check against restricted names and existing users
                if let Some(_restriction) = ctx
                    .data::<NameChecker>()?
                    .check_name(&new_login_name)
                    .await?
                {
                    return Err(graphql_error(
                        "LOGIN_NAME_UNAVAILABLE",
                        "Login name is not available",
                    ));
                }

                let existing = sqlx::query!(
                    "SELECT id FROM users WHERE login_name = $1 AND id != $2",
                    new_login_name,
                    user.id as _
                )
                .fetch_optional(ctx.data::<PgPool>()?)
                .await?;

                if existing.is_some() {
                    return Err(graphql_error(
                        "LOGIN_NAME_UNAVAILABLE",
                        "Login name is not available",
                    ));
                }

                // Add email notification for login name change
                emails.push(MailgunMessage {
                    to: user.email.clone(),
                    template: MailgunTemplate::LoginNameChange(LoginNameChangeData {
                        username: user.name.clone(),
                        old_login_name: user.login_name.clone(),
                        new_login_name: new_login_name.clone(),
                    }),
                    locale: user.locale.clone(),
                });

                has_update = true;
                query.push("login_name = ");
                query.push_bind_unseparated(new_login_name);
                query.push("last_login_name_change = NOW()");
            }

            // Handle display name changes
            if let Some(new_name) = changes.name.clone()
                && new_name != user.name
            {
                // Check if this is capitalization-only change
                let is_capitalization_only = new_name.to_lowercase() == user.name.to_lowercase();
                let will_use_token = !is_capitalization_only && user.name_change_tokens > 0;
                let needs_cooldown_check = !is_capitalization_only && user.name_change_tokens == 0;

                // Check cooldown if not using token and not capitalization-only
                if needs_cooldown_check && let Some(last_change) = user.last_name_change {
                    let time_since_change = Utc::now() - last_change;
                    if time_since_change < DISPLAY_NAME_CHANGE_COOLDOWN {
                        let time_remaining = DISPLAY_NAME_CHANGE_COOLDOWN - time_since_change;
                        let days_remaining = time_remaining.num_days();
                        return Err(graphql_error(
                            "RATE_LIMITED",
                            format!(
                                "Display name can only be changed once every {} days. {} days remaining.",
                                DISPLAY_NAME_CHANGE_COOLDOWN.num_days(),
                                days_remaining
                            ),
                        ));
                    }
                }

                if let Err(message) = validate_display_name_format(&new_name) {
                    return Err(graphql_error("INVALID_DISPLAY_NAME", message));
                }

                // Check against restricted names and existing users
                if let Some(_restriction) = ctx.data::<NameChecker>()?.check_name(&new_name).await?
                {
                    return Err(graphql_error(
                        "DISPLAY_NAME_UNAVAILABLE",
                        "Display name is not available",
                    ));
                }

                let existing = sqlx::query!(
                    "SELECT id FROM users WHERE name = $1 AND id != $2",
                    new_name,
                    user.id as _
                )
                .fetch_optional(ctx.data::<PgPool>()?)
                .await?;

                if existing.is_some() {
                    return Err(graphql_error(
                        "DISPLAY_NAME_UNAVAILABLE",
                        "Display name is not available",
                    ));
                }

                has_update = true;
                query.push("name = ");
                query.push_bind_unseparated(new_name.clone());
                published_messages.push(PublishedUserMessage::DisplayNameChanged {
                    user_id: user.id,
                    name: new_name,
                });

                // Update tokens and/or timestamp based on change type
                if will_use_token {
                    query.push("name_change_tokens = name_change_tokens - 1");
                } else if !is_capitalization_only {
                    query.push("last_name_change = NOW()");
                }
                // Capitalization-only changes don't update tokens or timestamp
            }

            if let Some(email) = changes.email
                && email != user.email
            {
                emails.push(MailgunMessage {
                    to: user.email.clone(),
                    template: MailgunTemplate::EmailChange(EmailChangeData {
                        username: user.name.clone(),
                    }),
                    locale: user.locale.clone(),
                });
                let code = gen_random_code();
                let ip: IpNetwork = ctx.data::<ClientIp>()?.0.into();
                email_verification = Some(sqlx::query!(
                    r#"
                            INSERT INTO email_verifications
                            (user_id, email, verification_code, request_ip)
                            VALUES
                            ($1, $2, $3, $4)
                        "#,
                    user.id as _,
                    email.clone(),
                    code,
                    ip,
                ));
                emails.push(MailgunMessage {
                    to: email.clone(),
                    template: MailgunTemplate::EmailVerification(EmailVerificationData {
                        username: user.name.clone(),
                        code,
                    }),
                    locale: user.locale.clone(),
                });
                published_messages.push(PublishedUserMessage::EmailChanged {
                    user_id: user.id,
                    email: email.clone(),
                });

                has_update = true;

                query.push("email_verified = FALSE, email = ");
                query.push_bind_unseparated(email);
            }
        }

        query.push(" WHERE id = ");
        query.push_bind(user.id);

        if !has_update && update_password_query.is_none() {
            return Ok(user.clone());
        }

        let update_password_query = match update_password_query {
            Some(query) => Some(query.await?),
            None => None,
        };

        let mut tx = ctx
            .data::<PgPool>()?
            .begin()
            .await
            .wrap_err("Failed to start transaction")?;

        if let Some(query) = update_password_query {
            query
                .execute(&mut *tx)
                .await
                .wrap_err("Failed to update password")?;
        }
        if has_update {
            // Set audit context before the update
            let client_ip = ctx.data::<ClientIp>()?;
            let user_agent = ctx.data::<Option<TypedHeader<UserAgent>>>()?;
            let session_id = match ctx.data::<SbSession>()? {
                SbSession::Authenticated(auth_session) => Some(auth_session.session_id.as_str()),
                _ => None,
            };

            set_audit_context(&mut tx, user.id, client_ip, user_agent, session_id, None).await?;

            query
                .build()
                .execute(&mut *tx)
                .await
                .wrap_err("Failed to update user data")?;
            if let Some(q) = email_verification {
                q.execute(&mut *tx)
                    .await
                    .wrap_err("Failed to insert email verification")?;
            }
        }

        tx.commit().await.wrap_err("Failed to commit transaction")?;

        let redis = ctx.data::<RedisPool>()?.clone();
        spawn_with_tracing(async move {
            for msg in published_messages.into_iter() {
                if let Err(e) = redis.publish(msg).await {
                    error!("Failed to publish message: {e:?}");
                }
            }
        });

        let mailgun = ctx.data::<Arc<MailgunClient>>()?;
        for email in emails.into_iter() {
            let mailgun = mailgun.clone();
            spawn_with_tracing(async move {
                if let Err(e) = mailgun.send(email).await {
                    error!("sending email failed: {e:?}")
                }
            });
        }

        if has_update {
            let user = ctx
                .data::<CurrentUserRepo>()?
                .load_cached_user(user.id, CacheBehavior::ForceRefresh)
                .await
                .wrap_err("Failed to update sessions")?;
            Ok(user)
        } else {
            Ok(user.clone())
        }
    }

    #[graphql(guard = RequiredPermission::EditPermissions)]
    async fn user_update_permissions(
        &self,
        ctx: &Context<'_>,
        user_id: SbUserId,
        permissions: SbPermissions,
    ) -> Result<SbUser> {
        let Some(actor) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };

        let db = ctx.data::<PgPool>()?;
        // The update and its staff action row must land together, so a permission change is never
        // committed without its record.
        let mut tx = db.begin().await.wrap_err("Failed to begin transaction")?;

        let previous = sqlx::query!(
            r#"
                SELECT edit_permissions, debug, ban_users, manage_leagues, manage_maps,
                    manage_map_pools, manage_matchmaking, manage_matchmaking_seasons,
                    manage_matchmaking_times, moderate_chat_channels,
                    manage_news, manage_bug_reports, manage_game_reports,
                    manage_restricted_names, manage_signup_codes, manage_live_streams,
                    use_development_client
                FROM permissions
                WHERE user_id = $1
                FOR UPDATE
            "#,
            user_id as _,
        )
        .fetch_optional(&mut *tx)
        .await
        .wrap_err("Failed to load current permissions")?
        .map(|r| SbPermissions {
            id: user_id,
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
            moderate_chat_channels: r.moderate_chat_channels,
            manage_news: r.manage_news,
            manage_bug_reports: r.manage_bug_reports,
            manage_game_reports: r.manage_game_reports,
            manage_restricted_names: r.manage_restricted_names,
            manage_signup_codes: r.manage_signup_codes,
            manage_live_streams: r.manage_live_streams,
        });

        let updated = sqlx::query!(
            r#"
                UPDATE permissions
                SET
                    edit_permissions = $2,
                    debug = $3,
                    ban_users = $4,
                    manage_leagues = $5,
                    manage_maps = $6,
                    manage_map_pools = $7,
                    manage_matchmaking = $8,
                    manage_matchmaking_seasons = $9,
                    manage_matchmaking_times = $10,
                    moderate_chat_channels = $11,
                    manage_news = $12,
                    manage_bug_reports = $13,
                    manage_game_reports = $14,
                    manage_restricted_names = $15,
                    manage_signup_codes = $16,
                    manage_live_streams = $17,
                    use_development_client = $18
                WHERE user_id = $1
            "#,
            user_id as _,
            permissions.edit_permissions,
            permissions.debug,
            permissions.ban_users,
            permissions.manage_leagues,
            permissions.manage_maps,
            permissions.manage_map_pools,
            permissions.manage_matchmaking,
            permissions.manage_matchmaking_seasons,
            permissions.manage_matchmaking_times,
            permissions.moderate_chat_channels,
            permissions.manage_news,
            permissions.manage_bug_reports,
            permissions.manage_game_reports,
            permissions.manage_restricted_names,
            permissions.manage_signup_codes,
            permissions.manage_live_streams,
            permissions.use_development_client,
        )
        .execute(&mut *tx)
        .await?;

        if updated.rows_affected() > 0
            && let Some(previous) = previous
            && let Some(details) = permission_edit_details(&previous, &permissions)
        {
            sqlx::query!(
                r#"
                    INSERT INTO staff_actions (kind, actor_id, target_user_id, details)
                    VALUES ($1, $2, $3, $4)
                "#,
                STAFF_ACTION_KIND_PERMISSION_EDIT,
                actor.id as _,
                user_id as _,
                details,
            )
            .execute(&mut *tx)
            .await
            .wrap_err("Failed to record staff action")?;
        }

        tx.commit().await.wrap_err("Failed to commit transaction")?;

        let user = ctx
            .data::<CurrentUserRepo>()?
            .load_cached_user(user_id, CacheBehavior::ForceRefresh)
            .await?;

        ctx.data::<RedisPool>()?
            .publish(PublishedUserMessage::PermissionsChanged {
                user_id,
                permissions,
            })
            .await?;

        Ok(user.into())
    }

    /// Forcibly changes a user's display name. Optionally grants them a name change token so they
    /// can pick a replacement themselves without waiting out the usual cooldown.
    #[graphql(guard = RequiredPermission::BanUsers)]
    async fn user_admin_change_display_name(
        &self,
        ctx: &Context<'_>,
        user_id: SbUserId,
        new_name: String,
        grant_token: bool,
        reason: Option<String>,
    ) -> Result<SbUser> {
        let Some(admin) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };

        let reason = reason
            .map(|r| r.trim().to_owned())
            .filter(|r| !r.is_empty());

        let db = ctx.data::<PgPool>()?;
        let Some(target) = sqlx::query!(
            r#"SELECT name::TEXT as "name!" FROM users WHERE id = $1"#,
            user_id as _,
        )
        .fetch_optional(db)
        .await?
        else {
            return Err(graphql_error("USER_NOT_FOUND", "User not found"));
        };

        if let Err(message) = validate_display_name_format(&new_name) {
            return Err(graphql_error("INVALID_DISPLAY_NAME", message));
        }

        if target.name == new_name {
            return Err(graphql_error(
                "DISPLAY_NAME_UNCHANGED",
                "User already has that display name",
            ));
        }

        if let Some(_restriction) = ctx.data::<NameChecker>()?.check_name(&new_name).await? {
            return Err(graphql_error(
                "DISPLAY_NAME_UNAVAILABLE",
                "Display name is not available",
            ));
        }

        let existing = sqlx::query!(
            "SELECT id FROM users WHERE name = $1 AND id != $2",
            new_name,
            user_id as _,
        )
        .fetch_optional(db)
        .await?;
        if existing.is_some() {
            return Err(graphql_error(
                "DISPLAY_NAME_UNAVAILABLE",
                "Display name is not available",
            ));
        }

        let client_ip = ctx.data::<ClientIp>()?;
        let user_agent = ctx.data::<Option<TypedHeader<UserAgent>>>()?;
        let session_id = match ctx.data::<SbSession>()? {
            SbSession::Authenticated(auth_session) => Some(auth_session.session_id.as_str()),
            _ => None,
        };

        let mut tx = db.begin().await.wrap_err("Failed to start transaction")?;
        set_audit_context(
            &mut tx,
            admin.id,
            client_ip,
            user_agent,
            session_id,
            reason.as_deref(),
        )
        .await?;

        // A forced rename leaves `last_name_change` alone: it isn't the user's own change, so it
        // must neither consume nor restart the cooldown on the change they can make themselves.
        sqlx::query!(
            r#"
                UPDATE users
                SET name = $1, name_change_tokens = name_change_tokens + $2
                WHERE id = $3
            "#,
            new_name,
            i32::from(grant_token),
            user_id as _,
        )
        .execute(&mut *tx)
        .await
        .wrap_err("Failed to update display name")?;

        tx.commit().await.wrap_err("Failed to commit transaction")?;

        let user = ctx
            .data::<CurrentUserRepo>()?
            .load_cached_user(user_id, CacheBehavior::ForceRefresh)
            .await
            .wrap_err("Failed to refresh cached user")?;

        let redis = ctx.data::<RedisPool>()?.clone();
        let message = PublishedUserMessage::DisplayNameChanged {
            user_id,
            name: user.name.clone(),
        };
        spawn_with_tracing(async move {
            if let Err(e) = redis.publish(message).await {
                error!("Failed to publish message: {e:?}");
            }
        });

        Ok(user.into())
    }

    #[graphql(guard = RequiredPermission::ManageRestrictedNames)]
    async fn user_add_restricted_name(
        &self,
        ctx: &Context<'_>,
        pattern: String,
        kind: RestrictedNameKind,
        reason: RestrictedNameReason,
    ) -> Result<NameRestriction> {
        let Some(user) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };

        if kind == RestrictedNameKind::Regex
            && let Err(e) = create_case_insensitive_regex(&pattern)
        {
            return Err(graphql_error(
                "INVALID_REGEX",
                format!("Invalid regex: {e}"),
            ));
        }

        let restriction = ctx
            .data::<NameChecker>()?
            .add_restriction(pattern, kind, reason, user.id)
            .await
            .map_err(|e| {
                graphql_error(
                    "INTERNAL_SERVER_ERROR",
                    format!("Failed to add restriction: {e}"),
                )
            })?;

        Ok(restriction)
    }

    #[graphql(guard = RequiredPermission::ManageRestrictedNames)]
    async fn user_delete_restricted_name(&self, ctx: &Context<'_>, id: i32) -> Result<u64> {
        let result = ctx
            .data::<NameChecker>()?
            .delete_restriction(id)
            .await
            .map_err(|e| {
                graphql_error(
                    "INTERNAL_SERVER_ERROR",
                    format!("Failed to remove restriction: {e}"),
                )
            })?;

        Ok(result)
    }

    #[graphql(guard = RequiredPermission::ManageRestrictedNames)]
    async fn user_test_restricted_name(
        &self,
        ctx: &Context<'_>,
        name: String,
    ) -> Result<Option<NameRestriction>> {
        let result = ctx
            .data::<NameChecker>()?
            .check_name(&name)
            .await
            .map_err(|e| {
                graphql_error(
                    "INTERNAL_SERVER_ERROR",
                    format!("Failed to check name: {e}"),
                )
            })?;

        Ok(result)
    }

    #[graphql(guard = RequiredPermission::ManageSignupCodes)]
    async fn create_signup_code(
        &self,
        ctx: &Context<'_>,
        input: CreateSignupCodeInput,
    ) -> Result<SignupCode> {
        let Some(user) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };

        // Check expiry date is in the future
        if input.expires_at <= Utc::now() {
            return Err(graphql_error(
                "INVALID_EXPIRY_DATE",
                "Expiry date must be in the future",
            ));
        }

        // Generate a unique code
        let mut attempts = 0;
        const MAX_ATTEMPTS: i32 = 10;

        loop {
            let generated_code = gen_random_code();

            // Check if this code already exists
            let existing = sqlx::query!(
                "SELECT id FROM user_signup_codes WHERE code = $1 AND NOT exhausted",
                generated_code
            )
            .fetch_optional(ctx.data::<PgPool>()?)
            .await?;

            if existing.is_none() {
                // Code is unique, create the signup code
                let code = sqlx::query_as!(
                    SignupCode,
                    r#"
                    INSERT INTO user_signup_codes (code, created_by, expires_at, max_uses, notes)
                    VALUES ($1, $2, $3, $4, $5)
                    RETURNING id, code, created_at, created_by as "created_by: _", expires_at,
                        max_uses, uses, exhausted, notes
                    "#,
                    generated_code,
                    user.id as _,
                    input.expires_at,
                    input.max_uses,
                    input.notes,
                )
                .fetch_one(ctx.data::<PgPool>()?)
                .await?;

                return Ok(code);
            }

            attempts += 1;
            if attempts >= MAX_ATTEMPTS {
                return Err(graphql_error(
                    "CODE_GENERATION_FAILED",
                    "Failed to generate a unique signup code after multiple attempts",
                ));
            }
        }
    }
}

#[derive(Clone, Default, Eq, PartialEq, InputObject)]
pub struct UpdateCurrentUserChanges {
    // The email pattern must be kept in step with `EMAIL_PATTERN` in common/constants.ts (and the
    // copy asserted in `email_pattern_tests`).
    #[graphql(validator(
        min_length = 3,
        max_length = 100,
        regex = r"^[^@\s\p{Cc}\p{Cf}]+@[^@\s\p{Cc}\p{Cf}.]+(?:\.[^@\s\p{Cc}\p{Cf}.]+)+$"
    ))]
    pub email: Option<String>,
    #[graphql(secret, validator(min_length = 6))]
    pub new_password: Option<String>,
    // TODO(tec27): Implement custom username validator that combines these
    // things
    #[graphql(validator(
        min_length = 1,
        max_length = 16,
        regex = r"^[A-Za-z0-9`~!$^&*()\[\]\-_+=.{}]+$",
    ))]
    pub login_name: Option<String>,
    #[graphql(validator(
        min_length = 1,
        max_length = 16,
        regex = r"^[A-Za-z0-9`~!$^&*()\[\]\-_+=.{}]+$",
    ))]
    pub name: Option<String>,
}

#[derive(SimpleObject, sqlx::FromRow, Clone, Debug)]
#[graphql(complex)]
pub struct SignupCode {
    pub id: uuid::Uuid,
    pub code: String,
    pub created_at: DateTime<Utc>,
    #[graphql(skip)]
    pub created_by: Option<SbUserId>,
    pub expires_at: DateTime<Utc>,
    pub max_uses: Option<i32>,
    pub uses: i32,
    pub exhausted: bool,
    pub notes: Option<String>,
}

#[ComplexObject]
impl SignupCode {
    async fn created_by_user(&self, ctx: &Context<'_>) -> Result<Option<SbUser>> {
        if let Some(user_id) = self.created_by {
            ctx.data::<DataLoader<UsersLoader>>()?
                .load_one(user_id)
                .await
        } else {
            Ok(None)
        }
    }
}

#[derive(InputObject)]
pub struct CreateSignupCodeInput {
    pub expires_at: DateTime<Utc>,
    pub max_uses: Option<i32>,
    pub notes: Option<String>,
}

/// Helper function to set audit context before updates. The audit triggers treat an empty
/// `app.change_reason` as no reason at all, so `change_reason` of `None` is sent as an empty
/// string.
async fn set_audit_context(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    current_user_id: SbUserId,
    client_ip: &ClientIp,
    user_agent: &Option<TypedHeader<UserAgent>>,
    session_id: Option<&str>,
    change_reason: Option<&str>,
) -> Result<(), sqlx::Error> {
    let user_agent_string = user_agent
        .as_ref()
        .map(|TypedHeader(ua)| ua.as_str())
        .unwrap_or("unknown");

    sqlx::query!(
        r#"
        SELECT
            set_config('app.current_user_id', $1, true) as current_user_config,
            set_config('app.client_ip', $2, true) as client_ip_config,
            set_config('app.user_agent', $3, true) as user_agent_config,
            set_config('app.session_id', $4, true) as session_id_config,
            set_config('app.change_reason', $5, true) as change_reason_config
        "#,
        current_user_id.0.to_string(),
        client_ip.0.to_string(),
        user_agent_string,
        session_id,
        change_reason.unwrap_or(""),
    )
    .fetch_one(&mut **tx)
    .await?;

    Ok(())
}

pub struct UsersLoader {
    db: PgPool,
    file_store: FileStore,
}

impl UsersLoader {
    pub fn new(db: PgPool, file_store: FileStore) -> Self {
        Self { db, file_store }
    }

    /// Converts a stored avatar path into a public URL, if the user has one.
    fn avatar_url(
        &self,
        avatar_path: Option<String>,
    ) -> Result<Option<String>, async_graphql::Error> {
        avatar_path
            .as_deref()
            .map(|p| self.file_store.url(p))
            .transpose()
            .map_err(|e| async_graphql::Error::new(e.to_string()))
    }
}

impl Loader<SbUserId> for UsersLoader {
    type Value = SbUser;
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[SbUserId]) -> Result<HashMap<SbUserId, Self::Value>, Self::Error> {
        let rows = sqlx::query!(
            r#"SELECT id as "id: SbUserId", name::TEXT as "name!", avatar_path
               FROM users WHERE id = ANY($1)"#,
            keys as _,
        )
        .fetch_all(&self.db)
        .await?;

        rows.into_iter()
            .map(|row| {
                let avatar_url = self.avatar_url(row.avatar_path)?;
                Ok((
                    row.id,
                    SbUser {
                        id: row.id,
                        name: row.name,
                        avatar_url,
                    },
                ))
            })
            .collect()
    }
}

impl Loader<String> for UsersLoader {
    type Value = SbUser;
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[String]) -> Result<HashMap<String, Self::Value>, Self::Error> {
        let rows = sqlx::query!(
            r#"SELECT id as "id: SbUserId", name::TEXT as "name!", avatar_path
               FROM users WHERE name = ANY($1)"#,
            keys,
        )
        .fetch_all(&self.db)
        .await?;

        rows.into_iter()
            .map(|row| {
                let avatar_url = self.avatar_url(row.avatar_path)?;
                Ok((
                    row.name.clone(),
                    SbUser {
                        id: row.id,
                        name: row.name,
                        avatar_url,
                    },
                ))
            })
            .collect()
    }
}

/// Repository implementation for retrieving/updating info about the current user. Utilizes a cache
/// in front of the DB for this purpose.
#[derive(Clone)]
pub struct CurrentUserRepo {
    db: PgPool,
    redis: RedisPool,
    file_store: FileStore,
}

// TODO(tec27): Move this somewhere common for other caches to use
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub enum CacheBehavior {
    #[default]
    AllowCached,
    ForceRefresh,
}

impl CurrentUserRepo {
    // NOTE(tec27): If you update this here, also update it in the node server's UserService.
    const USER_CACHE_TIME: Duration = Duration::from_secs(60 * 60);

    pub fn new(db: PgPool, redis: RedisPool, file_store: FileStore) -> Self {
        Self {
            db,
            redis,
            file_store,
        }
    }

    fn user_cache_key(user_id: SbUserId) -> String {
        format!("users:{}", user_id.0)
    }

    pub async fn load_cached_user(
        &self,
        user_id: SbUserId,
        cache_behavior: CacheBehavior,
    ) -> eyre::Result<CurrentUser> {
        if cache_behavior == CacheBehavior::AllowCached {
            let mut redis = self.redis.get().await?;
            match redis
                .get::<_, Option<String>>(&CurrentUserRepo::user_cache_key(user_id))
                .await
            {
                Ok(user_json) => {
                    if let Some(user_json) = user_json {
                        match serde_json::from_str::<CachedCurrentUser>(&user_json) {
                            Ok(user) => {
                                return Ok(user.into());
                            }
                            Err(e) => {
                                warn!("Failed to deserialize cached user: {e:?}");
                            }
                        }
                    }
                }
                Err(e) => {
                    error!("Failed to get cached user: {e:?}");
                }
            }
        }

        let db = self.db.clone();
        let (user, permissions) = tokio::join!(
            sqlx::query!(
                r#"
                    SELECT id as "id: SbUserId", name::TEXT as "name!",
                        login_name::TEXT as "login_name!", email, created, email_verified,
                        accepted_privacy_version, accepted_terms_version,
                        accepted_use_policy_version, accepted_rules_version, locale,
                        last_login_name_change, last_name_change, name_change_tokens,
                        avatar_path, staff_badge, title
                    FROM users
                    WHERE id = $1
                "#,
                user_id as _
            )
            .fetch_one(&db),
            sqlx::query_as!(
                SbPermissions,
                r#"
                    SELECT user_id as "id", edit_permissions, debug, ban_users, manage_leagues,
                        manage_maps, manage_map_pools, manage_matchmaking,
                        manage_matchmaking_seasons, manage_matchmaking_times,
                        moderate_chat_channels,
                        manage_news, manage_bug_reports, manage_game_reports,
                        manage_restricted_names, manage_signup_codes, manage_live_streams,
                        use_development_client
                    FROM permissions
                    WHERE user_id = $1
                "#,
                user_id as _
            )
            .fetch_one(&db)
        );

        let row = user.wrap_err("failed to load user")?;
        let avatar_url = row
            .avatar_path
            .as_deref()
            .map(|p| self.file_store.url(p))
            .transpose()
            .wrap_err("failed to build avatar url")?;
        let cached_user = CachedCurrentUser {
            user: SelfUser {
                id: row.id,
                name: row.name,
                login_name: row.login_name,
                email: row.email,
                // Stored as UTC without a zone, which is how the node server reads it too.
                created: row.created.and_utc(),
                email_verified: row.email_verified,
                accepted_privacy_version: row.accepted_privacy_version,
                accepted_terms_version: row.accepted_terms_version,
                accepted_use_policy_version: row.accepted_use_policy_version,
                accepted_rules_version: row.accepted_rules_version,
                locale: row.locale,
                last_login_name_change: row.last_login_name_change,
                last_name_change: row.last_name_change,
                name_change_tokens: row.name_change_tokens,
                avatar_url,
                staff_badge: row.staff_badge.then_some(true),
                title: row.title,
            },
            permissions: permissions.wrap_err("failed to load permissions")?,
        };

        let mut redis = self
            .redis
            .get()
            .await
            .wrap_err("Couldn't get redis connection")?;
        redis
            .set_ex::<_, _, ()>(
                CurrentUserRepo::user_cache_key(user_id),
                serde_json::to_string(&cached_user).wrap_err("Failed to serialize cached user")?,
                CurrentUserRepo::USER_CACHE_TIME.as_secs(),
            )
            .await
            .wrap_err("Failed to save cached user")?;

        Ok(cached_user.into())
    }
}

#[skip_serializing_none]
#[derive(Clone, Debug, Deserialize, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct SelfUser {
    pub id: SbUserId,
    pub name: String,
    pub login_name: String,
    pub email: String,
    /// When the account was created. The node server reads this cache as its session user and
    /// hands it to clients, which need it. Required, so an entry written without it fails to
    /// deserialize and gets reloaded from the DB (and rewritten) instead.
    #[serde(with = "ts_milliseconds")]
    pub created: DateTime<Utc>,
    pub email_verified: bool,
    pub accepted_privacy_version: i32,
    pub accepted_terms_version: i32,
    pub accepted_use_policy_version: i32,
    /// Cache entries that lack this field are treated as version 0 (no rules accepted yet), so
    /// the field must tolerate being absent when deserializing.
    #[serde(default)]
    pub accepted_rules_version: i32,
    pub locale: Option<String>,
    #[serde(default, with = "ts_milliseconds_option")]
    pub last_login_name_change: Option<DateTime<Utc>>,
    #[serde(default, with = "ts_milliseconds_option")]
    pub last_name_change: Option<DateTime<Utc>>,
    pub name_change_tokens: i32,
    /// A fully-qualified URL to the user's uploaded avatar, or null if they haven't uploaded one.
    /// Populated from `avatar_path` (converted to a URL) when loading from the DB; matches the
    /// `avatarUrl` field the node server writes to the shared cache.
    pub avatar_url: Option<String>,
    /// Matches the `staffBadge` field the node server writes to the shared cache: `Some(true)`
    /// for accounts with the badge, and omitted (`None`) otherwise, rather than `Some(false)`.
    pub staff_badge: Option<bool>,
    /// Matches the `title` field the node server writes to the shared cache: the id of the title
    /// the user displays, omitted when they display the default one. Carried through as-is so a
    /// cache entry this server writes doesn't drop it.
    pub title: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedCurrentUser {
    user: SelfUser,
    permissions: SbPermissions,
}

impl From<CachedCurrentUser> for CurrentUser {
    fn from(value: CachedCurrentUser) -> Self {
        CurrentUser {
            id: value.user.id,
            name: value.user.name,
            login_name: value.user.login_name,
            email: value.user.email,
            email_verified: value.user.email_verified,
            accepted_privacy_version: value.user.accepted_privacy_version,
            accepted_terms_version: value.user.accepted_terms_version,
            accepted_use_policy_version: value.user.accepted_use_policy_version,
            accepted_rules_version: value.user.accepted_rules_version,
            locale: value.user.locale,
            last_login_name_change: value.user.last_login_name_change,
            last_name_change: value.user.last_name_change,
            name_change_tokens: value.user.name_change_tokens,
            avatar_url: value.user.avatar_url,

            permissions: value.permissions,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;

    #[test]
    fn self_user_deserialization_all_fields() {
        let json = r#"
        {
            "id": 1,
            "name": "User_Name",
            "loginName": "user_login",
            "email": "user@example.com",
            "created": 1467203283756,
            "emailVerified": true,
            "acceptedPrivacyVersion": 1,
            "acceptedTermsVersion": 1,
            "acceptedUsePolicyVersion": 1,
            "acceptedRulesVersion": 1,
            "locale": "en-US",
            "lastLoginNameChange": 1755642889407,
            "lastNameChange": 1755642889407,
            "nameChangeTokens": 0,
            "staffBadge": true,
            "title": "hiveMind"
        }
        "#;

        let user: SelfUser = serde_json::from_str(json).unwrap();

        assert_eq!(user.id, SbUserId(1));
        assert_eq!(user.name, "User_Name");
        assert_eq!(user.login_name, "user_login");
        assert_eq!(user.email, "user@example.com");
        assert_eq!(user.created.timestamp_millis(), 1467203283756);
        assert!(user.email_verified);
        assert_eq!(user.accepted_privacy_version, 1);
        assert_eq!(user.accepted_terms_version, 1);
        assert_eq!(user.accepted_use_policy_version, 1);
        assert_eq!(user.accepted_rules_version, 1);
        assert_eq!(user.locale, Some("en-US".into()));
        assert_eq!(
            user.last_login_name_change,
            Some(
                DateTime::from_timestamp_millis(1755642889407)
                    .unwrap()
                    .with_timezone(&Utc)
            )
        );
        assert_eq!(
            user.last_name_change,
            Some(
                DateTime::from_timestamp_millis(1755642889407)
                    .unwrap()
                    .with_timezone(&Utc)
            )
        );
        assert_eq!(user.name_change_tokens, 0);
        assert_eq!(user.staff_badge, Some(true));
        assert_eq!(user.title, Some("hiveMind".into()));
    }

    #[test]
    fn self_user_deserialization_optional_nulls() {
        let json = r#"
        {
            "id": 1,
            "name": "User_Name",
            "loginName": "user_login",
            "email": "user@example.com",
            "created": 1467203283756,
            "emailVerified": true,
            "acceptedPrivacyVersion": 1,
            "acceptedTermsVersion": 1,
            "acceptedRulesVersion": 1,
            "acceptedUsePolicyVersion": 1,
            "locale": null,
            "lastLoginNameChange": null,
            "lastNameChange": null,
            "nameChangeTokens": 0
        }
        "#;

        let user: SelfUser = serde_json::from_str(json).unwrap();

        assert_eq!(user.id, SbUserId(1));
        assert_eq!(user.name, "User_Name");
        assert_eq!(user.login_name, "user_login");
        assert_eq!(user.email, "user@example.com");
        assert!(user.email_verified);
        assert_eq!(user.accepted_privacy_version, 1);
        assert_eq!(user.accepted_terms_version, 1);
        assert_eq!(user.accepted_use_policy_version, 1);
        assert_eq!(user.accepted_rules_version, 1);
        assert!(user.locale.is_none());
        assert!(user.last_login_name_change.is_none());
        assert!(user.last_name_change.is_none());
        assert_eq!(user.name_change_tokens, 0);
        assert!(user.staff_badge.is_none());
    }

    #[test]
    fn self_user_deserialization_optional_missing() {
        // Test that SelfUser deserializes with all its optional fields missing
        let json = r#"
        {
            "id": 1,
            "name": "User_Name",
            "loginName": "user_login",
            "email": "user@example.com",
            "created": 1467203283756,
            "emailVerified": true,
            "acceptedPrivacyVersion": 1,
            "acceptedTermsVersion": 1,
            "acceptedUsePolicyVersion": 1,
            "nameChangeTokens": 0
        }
        "#;

        let user: SelfUser = serde_json::from_str(json).unwrap();

        assert_eq!(user.id, SbUserId(1));
        assert_eq!(user.name, "User_Name");
        assert_eq!(user.login_name, "user_login");
        assert_eq!(user.email, "user@example.com");
        assert!(user.email_verified);
        assert_eq!(user.accepted_privacy_version, 1);
        assert_eq!(user.accepted_terms_version, 1);
        assert_eq!(user.accepted_use_policy_version, 1);
        // The JSON above omits the field, as cache entries written without it do.
        assert_eq!(user.accepted_rules_version, 0);
        assert!(user.locale.is_none());
        assert!(user.last_login_name_change.is_none());
        assert!(user.last_name_change.is_none());
        assert_eq!(user.name_change_tokens, 0);
        assert!(user.staff_badge.is_none());
    }

    #[test]
    fn self_user_serialization_skips_nones() {
        let user = SelfUser {
            id: SbUserId(1),
            name: "User_Name".into(),
            login_name: "user_login".into(),
            email: "user@example.com".into(),
            created: DateTime::from_timestamp_millis(1467203283756).unwrap(),
            email_verified: true,
            accepted_privacy_version: 1,
            accepted_terms_version: 1,
            accepted_use_policy_version: 1,
            accepted_rules_version: 1,
            locale: None,
            last_login_name_change: None,
            last_name_change: None,
            name_change_tokens: 0,
            avatar_url: None,
            staff_badge: None,
            title: None,
        };

        let json = serde_json::to_string(&user).unwrap();
        let parsed: Value = serde_json::from_str(&json).unwrap();

        assert!(parsed.get("locale").is_none());
        assert!(parsed.get("lastLoginNameChange").is_none());
        assert!(parsed.get("lastNameChange").is_none());
        assert!(parsed.get("staffBadge").is_none());
        assert!(parsed.get("title").is_none());
        assert_eq!(parsed["created"], 1467203283756i64);
    }

    #[test]
    fn self_user_deserialization_rejects_missing_created() {
        // A cache entry without `created` has to be reloaded from the DB rather than handed to
        // the node server's session as is.
        let json = r#"
        {
            "id": 1,
            "name": "User_Name",
            "loginName": "user_login",
            "email": "user@example.com",
            "emailVerified": true,
            "acceptedPrivacyVersion": 1,
            "acceptedTermsVersion": 1,
            "acceptedUsePolicyVersion": 1,
            "nameChangeTokens": 0
        }
        "#;

        assert!(serde_json::from_str::<SelfUser>(json).is_err());
    }
}

#[cfg(test)]
mod email_pattern_tests {
    use regex::Regex;

    // The validator attribute on `UpdateCurrentUserChanges.email` only accepts a string literal, so
    // this copy is checked against the source text to keep the two identical.
    const EMAIL_PATTERN: &str =
        r"^[^@\s\p{Cc}\p{Cf}]+@[^@\s\p{Cc}\p{Cf}.]+(?:\.[^@\s\p{Cc}\p{Cf}.]+)+$";

    #[test]
    fn pattern_matches_the_validator_attribute() {
        let attribute = format!("regex = r\"{EMAIL_PATTERN}\"");
        assert!(include_str!("mod.rs").contains(&attribute));
    }

    #[test]
    fn pattern_accepts_and_rejects_addresses() {
        let re = Regex::new(EMAIL_PATTERN).expect("pattern must compile");
        for ok in [
            "foo@example.org",
            "a.b+c@mail.example.org",
            "jos\u{e9}@exampl\u{e9}.org",
        ] {
            assert!(re.is_match(ok), "{ok:?} should be accepted");
        }
        for bad in [
            "foo @example.org",
            " foo@example.org",
            "foo@example.org ",
            "foo\t@example.org",
            "foo\n@example.org",
            "fo\u{200b}o@example.org",
            "\u{feff}foo@example.org",
            "foo@@example.org",
            "foo@bar@example.org",
            "foo@gmail",
            "foo@example..org",
            "foo@.org",
            "foo@example.org.",
            "@example.org",
        ] {
            assert!(!re.is_match(bad), "{bad:?} should be rejected");
        }
    }
}
