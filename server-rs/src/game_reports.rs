use std::collections::HashMap;
use std::time::Duration;

use async_graphql::connection::{Connection, Edge, query};
use async_graphql::dataloader::{DataLoader, Loader};
use async_graphql::{
    ComplexObject, Context, InputObject, Object, Result, SchemaBuilder, SimpleObject,
};
use chrono::{DateTime, Utc};
use color_eyre::eyre::{self, WrapErr, eyre};
use serde::{Deserialize, Serialize};
use sqlx::{PgConnection, PgPool, QueryBuilder};
use typeshare::typeshare;
use uuid::Uuid;

use crate::file_store::FileStore;
use crate::game_commends::{GameFeedbackKind, lock_and_check_feedback};
use crate::games::{Game, GamesLoader};
use crate::graphql::errors::graphql_error;
use crate::graphql::schema_builder::SchemaBuilderModule;
use crate::redis::RedisPool;
use crate::users::permissions::RequiredPermission;
use crate::users::{CurrentUser, SbUser, SbUserId, UsersLoader};

/// The most reports a single user can file in a rolling hour. This exists only to stop outright
/// spam (e.g. reporting every player in one's match history); it's sized so the worst honest case —
/// a fully cursed 3v3, five reports — fits comfortably.
const MAX_REPORTS_PER_HOUR: i64 = 10;

/// How long a minted replay-download URL stays valid. Generous enough that an admin can open it a
/// while after loading the report.
const REPLAY_URL_EXPIRY: Duration = Duration::from_secs(60 * 60);

/// The length of the "recent" window in a user's report history.
const RECENT_WINDOW_DAYS: i64 = 30;

/// The most reporters listed in a user's report history.
const REPORT_HISTORY_REPORTER_LIMIT: i64 = 10;

pub struct GameReportsModule {
    db_pool: PgPool,
}

impl GameReportsModule {
    pub fn new(db_pool: PgPool) -> Self {
        Self { db_pool }
    }
}

impl SchemaBuilderModule for GameReportsModule {
    fn apply<Q, M, S>(&self, builder: SchemaBuilder<Q, M, S>) -> SchemaBuilder<Q, M, S> {
        builder
            .data(GameReportsRepo::new(self.db_pool.clone()))
            .data(DataLoader::new(
                GameReportStatsLoader::new(self.db_pool.clone()),
                tokio::spawn,
            ))
            .data(DataLoader::new(
                BestReplayLoader::new(self.db_pool.clone()),
                tokio::spawn,
            ))
    }
}

/// Why a player was reported. Stored in the `reason` TEXT column (not a PG enum) so the vocabulary
/// stays a code-only change; the DB string form is defined by [`GameReportReason::to_db`].
#[derive(Copy, Clone, Debug, PartialEq, Eq, async_graphql::Enum)]
pub enum GameReportReason {
    /// Any mechanism of unfair advantage: hacks, third-party tools, or game/map exploit abuse.
    Cheating,
    /// Left the game mid-match (mostly relevant for allies in team games). Note this is distinct
    /// from queue dodging, which is handled automatically by matchmaking bans.
    Abandoning,
    /// Stayed in the game but sabotaged it: feeding, intentional losing, AFK, refusing to play.
    Griefing,
    /// Harassment, hate speech, or toxicity in game chat.
    AbusiveChat,
    /// Anything else; the details field is required for this reason.
    Other,
}

impl GameReportReason {
    /// Every reason, in declaration order.
    const ALL: [Self; 5] = [
        Self::Cheating,
        Self::Abandoning,
        Self::Griefing,
        Self::AbusiveChat,
        Self::Other,
    ];

    fn to_db(self) -> &'static str {
        match self {
            Self::Cheating => "cheating",
            Self::Abandoning => "abandoning",
            Self::Griefing => "griefing",
            Self::AbusiveChat => "abusive_chat",
            Self::Other => "other",
        }
    }

    fn from_db(value: &str) -> eyre::Result<Self> {
        Ok(match value {
            "cheating" => Self::Cheating,
            "abandoning" => Self::Abandoning,
            "griefing" => Self::Griefing,
            "abusive_chat" => Self::AbusiveChat,
            "other" => Self::Other,
            other => return Err(eyre!("unknown game report reason: {other}")),
        })
    }
}

/// The outcome of resolving a report. `Dismissed` (unfounded / insufficient evidence) is kept
/// distinct from `Abusive` (the report itself was bad-faith) so the two never get conflated in the
/// reporter-credibility stats. Stored in the `resolution` TEXT column.
#[derive(Copy, Clone, Debug, PartialEq, Eq, async_graphql::Enum)]
pub enum GameReportResolution {
    /// The report was valid and action was taken.
    Actioned,
    /// Unfounded or insufficient evidence.
    Dismissed,
    /// The report itself was bad-faith (false reporting, harassment-by-report).
    Abusive,
    /// A valid duplicate of another report for the same target/game.
    Duplicate,
}

impl GameReportResolution {
    fn to_db(self) -> &'static str {
        match self {
            Self::Actioned => "actioned",
            Self::Dismissed => "dismissed",
            Self::Abusive => "abusive",
            Self::Duplicate => "duplicate",
        }
    }

    fn from_db(value: &str) -> eyre::Result<Self> {
        Ok(match value {
            "actioned" => Self::Actioned,
            "dismissed" => Self::Dismissed,
            "abusive" => Self::Abusive,
            "duplicate" => Self::Duplicate,
            other => return Err(eyre!("unknown game report resolution: {other}")),
        })
    }
}

/// Messages published to Node (via Redis pub/sub) about game-report events. Node turns these into
/// user-facing notifications (and later shares the same channel with the Discord webhook). This is
/// deliberately kept as pub/sub rather than a direct write so the notification/webhook machinery
/// stays in Node, where the rest of it lives.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum PublishedGameReportMessage {
    /// A new report was filed. Node fires the moderation Discord webhook (the same way bug reports
    /// do); the payload carries what the webhook message needs so Node only has to resolve the two
    /// usernames.
    #[serde(rename_all = "camelCase")]
    ReportCreated {
        report_id: Uuid,
        reporter_id: SbUserId,
        reported_user_id: SbUserId,
        /// The DB reason string (e.g. `"cheating"`); Node maps it to a label.
        reason: String,
        details: Option<String>,
    },
    /// A report was resolved as `Actioned`. The listed users — the actioned report's reporter plus
    /// the reporters of any sibling reports (same game + target) that were resolved as `Duplicate` —
    /// should be told that a player they reported was punished. Content stays deliberately vague on
    /// the Node side (no names, no game link) as an anti-retaliation measure.
    #[serde(rename_all = "camelCase")]
    ReportActioned { reporter_ids: Vec<SbUserId> },
    /// A report was resolved, with any resolution. Node uses this to refresh the unresolved-report
    /// counts it pushes to admins.
    #[serde(rename_all = "camelCase")]
    ReportResolved { report_id: Uuid },
}

#[derive(SimpleObject)]
#[graphql(complex)]
pub struct GameReport {
    pub id: Uuid,
    #[graphql(skip)]
    pub game_id: Uuid,
    #[graphql(skip)]
    pub reporter_id: SbUserId,
    #[graphql(skip)]
    pub reported_user_id: SbUserId,
    pub reason: GameReportReason,
    pub details: Option<String>,
    /// How far into the game, in seconds of game time, the report was filed. Null for reports filed
    /// after the game.
    pub game_time_seconds: Option<i32>,
    pub created_at: DateTime<Utc>,
    pub resolved_at: Option<DateTime<Utc>>,
    #[graphql(skip)]
    pub resolver_id: Option<SbUserId>,
    pub resolution: Option<GameReportResolution>,
    pub resolution_notes: Option<String>,
}

#[ComplexObject]
impl GameReport {
    async fn reporter(&self, ctx: &Context<'_>) -> Result<Option<SbUser>> {
        ctx.data::<DataLoader<UsersLoader>>()?
            .load_one(self.reporter_id)
            .await
    }

    async fn reported_user(&self, ctx: &Context<'_>) -> Result<Option<SbUser>> {
        ctx.data::<DataLoader<UsersLoader>>()?
            .load_one(self.reported_user_id)
            .await
    }

    async fn resolver(&self, ctx: &Context<'_>) -> Result<Option<SbUser>> {
        let Some(resolver_id) = self.resolver_id else {
            return Ok(None);
        };
        ctx.data::<DataLoader<UsersLoader>>()?
            .load_one(resolver_id)
            .await
    }

    /// The reported game, so the admin UI can show context and link to it.
    async fn game(&self, ctx: &Context<'_>) -> Result<Option<Game>> {
        // Batched via a DataLoader so a list of reports doesn't fan out one query per row.
        let game = ctx
            .data::<DataLoader<GamesLoader>>()?
            .load_one(self.game_id)
            .await?;
        Ok(game.map(|g| g.into()))
    }

    /// The best (longest) replay for this game, if one was uploaded, as a signed download URL plus
    /// the file id + hash the client needs to cache and watch it. Guarded directly (not just via
    /// the query) because `report_game` returns a `GameReport` to any logged-in user and field
    /// guards aren't transitive — without this, a non-admin could select it off the mutation
    /// response and get a signed URL that skips the per-user replay ACLs.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn replay(&self, ctx: &Context<'_>) -> Result<Option<GameReportReplay>> {
        // The replay lookup is batched via a DataLoader (like `game`); the signed-URL mint stays
        // per-row since it's local crypto, not a DB query.
        let Some((replay_file_id, hash)) = ctx
            .data::<DataLoader<BestReplayLoader>>()?
            .load_one(self.game_id)
            .await?
        else {
            return Ok(None);
        };

        let file_store = ctx.data::<FileStore>()?;
        let url = file_store
            .signed_url_with_disposition(
                &format!("replays/{replay_file_id}.rep"),
                &format!("shieldbattery-{}.rep", self.game_id),
                REPLAY_URL_EXPIRY,
            )
            .await?;

        Ok(Some(GameReportReplay {
            replay_file_id,
            hash: hex_encode(&hash),
            url,
        }))
    }

    /// Credibility context for the reporter: how their past reports have resolved. Derived stats,
    /// not a stored score. Guarded directly (see `replay`) so it isn't reachable off the
    /// unguarded `report_game` mutation response. Batched via a DataLoader so a list of reports
    /// doesn't fan out one query per row.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn reporter_stats(&self, ctx: &Context<'_>) -> Result<GameReportUserStats> {
        let stats = ctx
            .data::<DataLoader<GameReportStatsLoader>>()?
            .load_one(self.reporter_id)
            .await?
            .unwrap_or_default();
        Ok(stats.as_reporter)
    }

    /// The mirror of `reporter_stats` for the reported user — surfaces reports filed *against* them
    /// (also catches brigading, where several reporters pile onto one player). Guarded directly
    /// (see `replay`), batched via the same DataLoader.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn reported_user_stats(&self, ctx: &Context<'_>) -> Result<GameReportUserStats> {
        let stats = ctx
            .data::<DataLoader<GameReportStatsLoader>>()?
            .load_one(self.reported_user_id)
            .await?
            .unwrap_or_default();
        Ok(stats.as_reported)
    }

    /// Other reports against the same player for the same game (this one excluded), newest first —
    /// so an admin sees the whole incident at once and doesn't, e.g., dismiss a report a sibling has
    /// already gotten actioned. Detail-view only (the list view doesn't select it), so no batching.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn sibling_reports(&self, ctx: &Context<'_>) -> Result<Vec<GameReport>> {
        ctx.data::<GameReportsRepo>()?
            .load_siblings(self.game_id, self.reported_user_id, self.id)
            .await
            .map_err(Into::into)
    }
}

#[derive(SimpleObject)]
pub struct GameReportReplay {
    pub replay_file_id: Uuid,
    /// Hex-encoded SHA-256 of the replay file; matches `GameReplayInfo.hash` on the client.
    pub hash: String,
    /// Signed URL for downloading the replay.
    pub url: String,
}

/// A count of how a user's reports (as reporter or as reported) have resolved.
#[derive(SimpleObject, Clone, Default)]
pub struct GameReportUserStats {
    pub total: i64,
    pub actioned: i64,
    pub dismissed: i64,
    pub abusive: i64,
    pub duplicate: i64,
    pub pending: i64,
}

/// How the reports a user received (or, for the all-time/recent split, a subset of them) were
/// resolved, plus how widely they were spread.
#[derive(SimpleObject, Clone, Default, Debug, PartialEq, Eq)]
pub struct UserReportHistoryCounts {
    /// Reports received.
    pub total: i64,
    /// Reports that are not resolved yet.
    pub pending: i64,
    /// Reports resolved as actioned.
    pub actioned: i64,
    /// Reports resolved as dismissed.
    pub dismissed: i64,
    /// Reports resolved as abusive.
    pub abusive: i64,
    /// Reports resolved as duplicates.
    pub duplicate: i64,
    /// How many distinct games the reports are about.
    pub games: i64,
    /// How many distinct players filed the reports.
    pub reporters: i64,
    /// How many games the user played in the same period.
    pub games_played: i64,
}

/// How many reports a user received for one reason.
#[derive(SimpleObject, Clone, Debug, PartialEq, Eq)]
pub struct UserReportReasonCount {
    pub reason: GameReportReason,
    /// Reports received for this reason.
    pub total: i64,
}

/// The reports a user received since the start of their most recent punishment.
#[derive(SimpleObject, Clone, Debug, PartialEq, Eq)]
pub struct UserReportsSincePunishment {
    /// When the user's most recent punishment started.
    pub punished_at: DateTime<Utc>,
    /// Reports received after `punishedAt`.
    pub reports: i64,
}

/// The reports one player filed against the user in the history.
#[derive(SimpleObject, Clone, Debug, PartialEq, Eq)]
pub struct UserReportHistoryReporter {
    /// Unique across entity kinds so clients can cache it.
    pub id: String,
    pub reporter_id: SbUserId,
    /// Reports this player filed against the user.
    pub total: i64,
    /// Those reports that are not resolved yet.
    pub pending: i64,
    /// Those reports resolved as actioned.
    pub actioned: i64,
    /// Those reports resolved as dismissed.
    pub dismissed: i64,
    /// Those reports resolved as abusive.
    pub abusive: i64,
    /// Those reports resolved as duplicates.
    pub duplicate: i64,
    /// When this player last reported the user.
    pub last_report_at: DateTime<Utc>,
}

/// A moderator's overview of the reports a player has received and filed.
#[derive(SimpleObject, Clone)]
pub struct UserReportHistory {
    /// Unique across entity kinds so clients can cache it.
    pub id: String,
    pub user_id: SbUserId,
    /// The length of the `recent` window, in days.
    pub recent_days: i64,
    /// Reports received over the player's whole history.
    pub all_time: UserReportHistoryCounts,
    /// Reports received within the last `recentDays` days. Games played counts the games that
    /// started in the same window.
    pub recent: UserReportHistoryCounts,
    /// Reports received per reason; always has every reason, in the enum's order.
    pub by_reason: Vec<UserReportReasonCount>,
    /// When the most recent report was received. Null when there are none.
    pub last_report_at: Option<DateTime<Utc>>,
    /// Reports since the player's most recent punishment of their own (one applied through a
    /// linked account doesn't count). Null when they have never been punished.
    pub since_last_punishment: Option<UserReportsSincePunishment>,
    /// The players who reported this player the most, most reports first.
    pub reporters: Vec<UserReportHistoryReporter>,
    /// How the reports this player filed against others were resolved.
    pub filed: GameReportUserStats,
}

fn report_history_id(user_id: SbUserId) -> String {
    format!("report-history:{}", user_id.0)
}

fn report_history_reporter_id(reported_user_id: SbUserId, reporter_id: SbUserId) -> String {
    format!(
        "report-history-reporter:{}:{}",
        reported_user_id.0, reporter_id.0
    )
}

/// Builds the per-reason list from the (possibly sparse, possibly unordered) grouped rows: one
/// entry for every reason in declaration order, zero where there are no rows.
fn fill_reason_counts(rows: &[(GameReportReason, i64)]) -> Vec<UserReportReasonCount> {
    GameReportReason::ALL
        .iter()
        .map(|&reason| UserReportReasonCount {
            reason,
            total: rows
                .iter()
                .filter(|(r, _)| *r == reason)
                .map(|(_, total)| total)
                .sum(),
        })
        .collect()
}

fn since_punishment(
    punished_at: Option<DateTime<Utc>>,
    reports: i64,
) -> Option<UserReportsSincePunishment> {
    punished_at.map(|punished_at| UserReportsSincePunishment {
        punished_at,
        reports,
    })
}

#[derive(InputObject)]
pub struct ReportGameInput {
    pub game_id: Uuid,
    pub reported_user_id: SbUserId,
    pub reason: GameReportReason,
    pub details: Option<String>,
    /// How far into the game, in seconds of game time, the report is being filed. Only set for
    /// reports filed while the game is being played.
    pub game_time_seconds: Option<i32>,
}

#[derive(InputObject, Default)]
pub struct GameReportFilter {
    /// Include already-resolved reports. Defaults to false (unresolved queue only).
    pub include_resolved: Option<bool>,
    /// Restrict to reports filed against this user (the "reports against" moderation view).
    pub reported_user_id: Option<SbUserId>,
    /// Restrict to reports filed by this user.
    pub reporter_id: Option<SbUserId>,
    /// Restrict to reports with this reason.
    pub reason: Option<GameReportReason>,
    /// Restrict to reports resolved with this resolution. Unresolved reports have no resolution,
    /// so this returns only resolved reports whether or not `includeResolved` is set.
    pub resolution: Option<GameReportResolution>,
}

/// The conditions `load_many` applies to the report list, before paging.
#[derive(Copy, Clone, Debug, Default)]
struct ReportListFilter {
    include_resolved: bool,
    reported_user_id: Option<SbUserId>,
    reporter_id: Option<SbUserId>,
    reason: Option<GameReportReason>,
    resolution: Option<GameReportResolution>,
}

impl From<GameReportFilter> for ReportListFilter {
    fn from(filter: GameReportFilter) -> Self {
        Self {
            include_resolved: filter.include_resolved.unwrap_or(false),
            reported_user_id: filter.reported_user_id,
            reporter_id: filter.reporter_id,
            reason: filter.reason,
            resolution: filter.resolution,
        }
    }
}

/// Appends the `AND ...` conditions for `filter` to a query whose WHERE clause is already open.
/// Unresolved-only applies unless resolved reports are included or a resolution is requested (an
/// unresolved report has no resolution, so a resolution filter already excludes them).
fn push_filter_conditions(builder: &mut QueryBuilder<sqlx::Postgres>, filter: &ReportListFilter) {
    if !filter.include_resolved && filter.resolution.is_none() {
        builder.push(" AND resolved_at IS NULL");
    }
    if let Some(reported_user_id) = filter.reported_user_id {
        builder.push(" AND reported_user_id = ");
        builder.push_bind(reported_user_id.0);
    }
    if let Some(reporter_id) = filter.reporter_id {
        builder.push(" AND reporter_id = ");
        builder.push_bind(reporter_id.0);
    }
    if let Some(reason) = filter.reason {
        builder.push(" AND reason = ");
        builder.push_bind(reason.to_db());
    }
    if let Some(resolution) = filter.resolution {
        builder.push(" AND resolution = ");
        builder.push_bind(resolution.to_db());
    }
}

/// Maximum length of the free-text details field in Unicode chars (not bytes — the client
/// validates in UTF-16 code units, which is always >= the char count, so counting chars here
/// guarantees anything the client accepts is accepted server-side too). The number matches the
/// bug-report limit.
const MAX_DETAILS_LEN: usize = 5000;

#[derive(Default)]
pub struct GameReportsQuery;

#[Object]
impl GameReportsQuery {
    /// Fetches a single report by id, for the admin detail view.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn game_report(&self, ctx: &Context<'_>, id: Uuid) -> Result<Option<GameReport>> {
        Ok(ctx.data::<GameReportsRepo>()?.load_one(id).await?)
    }

    /// A player's report history for moderators: what they received (all time and recently, by
    /// reason, by reporter), how it relates to their latest punishment, and how the reports they
    /// filed were resolved. Works for any user id; one without reports gets zeros.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn user_report_history(
        &self,
        ctx: &Context<'_>,
        user_id: SbUserId,
    ) -> Result<UserReportHistory> {
        Ok(ctx
            .data::<GameReportsRepo>()?
            .load_report_history(user_id)
            .await?)
    }

    /// Lists game reports for moderation, newest first. Unresolved-only by default; pass
    /// `includeResolved` to see everything. `reportedUserId`, `reporterId`, `reason` and
    /// `resolution` narrow the list and combine with AND. A `resolution` filter returns only
    /// resolved reports whether or not `includeResolved` is set.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn game_reports(
        &self,
        ctx: &Context<'_>,
        filter: Option<GameReportFilter>,
        after: Option<String>,
        before: Option<String>,
        first: Option<i32>,
        last: Option<i32>,
    ) -> Result<Connection<Uuid, GameReport>> {
        let repo = ctx.data::<GameReportsRepo>()?;
        let filter = filter.unwrap_or_default();
        let filter = ReportListFilter::from(filter);

        query(
            after,
            before,
            first,
            last,
            |after, before, first, last| async move {
                let first = first.map(|f| f.clamp(1, 100));
                let last = last.map(|l| l.clamp(1, 100));
                let count = first.or(last).unwrap_or(25);

                let (has_prev_page, has_next_page, reports) = repo
                    .load_many(
                        &filter,
                        after,
                        before,
                        count,
                        last.is_some() && first.is_none(),
                    )
                    .await?;

                let mut connection = Connection::new(has_prev_page, has_next_page);
                connection
                    .edges
                    .extend(reports.into_iter().map(|r| Edge::new(r.id, r)));
                Ok::<_, async_graphql::Error>(connection)
            },
        )
        .await
    }
}

#[derive(Default)]
pub struct GameReportsMutation;

#[Object]
impl GameReportsMutation {
    /// Files a report against another player from a game both users participated in, either while
    /// the game is being played or afterward until the game's feedback window closes. Any logged-in
    /// user may call this (subject to the reporting restriction and the per-hour cap), but not for a
    /// player they already commended in that game. Filed reports never expire; only the chance to
    /// file one does.
    async fn report_game(&self, ctx: &Context<'_>, input: ReportGameInput) -> Result<GameReport> {
        let Some(user) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };
        let reporter_id = user.id;

        if input.reported_user_id == reporter_id {
            return Err(graphql_error("BAD_REQUEST", "You can't report yourself"));
        }

        // Normalize details up front — trim, then treat whitespace-only as absent — so validation
        // sees exactly what gets stored and the column is consistently NULL vs non-empty text.
        let details = input
            .details
            .map(|d| d.trim().to_owned())
            .filter(|d| !d.is_empty());

        if matches!(input.reason, GameReportReason::Other) && details.is_none() {
            return Err(graphql_error(
                "BAD_REQUEST",
                "Details are required when the reason is Other",
            ));
        }
        if let Some(details) = &details
            && details.chars().count() > MAX_DETAILS_LEN
        {
            return Err(graphql_error("BAD_REQUEST", "Details are too long"));
        }
        if input.game_time_seconds.is_some_and(|s| s < 0) {
            return Err(graphql_error(
                "BAD_REQUEST",
                "The game time can't be negative",
            ));
        }

        let repo = ctx.data::<GameReportsRepo>()?;

        if repo.is_reporting_restricted(reporter_id).await? {
            return Err(graphql_error(
                "RESTRICTED",
                "You are currently restricted from reporting",
            ));
        }

        let mut tx = repo
            .db
            .begin()
            .await
            .wrap_err("Failed to start transaction")?;
        // Participation, the feedback window, and "commend or report, never both" are shared with
        // commends; this also holds the reporter's feedback lock until the transaction ends.
        lock_and_check_feedback(
            &mut tx,
            GameFeedbackKind::Report,
            input.game_id,
            reporter_id,
            input.reported_user_id,
        )
        .await?;

        if recent_report_count(&mut tx, reporter_id).await? >= MAX_REPORTS_PER_HOUR {
            return Err(graphql_error(
                "RATE_LIMITED",
                "You've filed too many reports recently. Please try again later.",
            ));
        }

        let report = create_report(
            &mut tx,
            input.game_id,
            reporter_id,
            input.reported_user_id,
            input.reason,
            details,
            input.game_time_seconds,
        )
        .await?;

        let report = report.ok_or_else(|| {
            graphql_error(
                "ALREADY_REPORTED",
                "You've already reported this player for this game",
            )
        })?;
        tx.commit().await.wrap_err("Failed to commit game report")?;

        // Let Node fire the moderation Discord webhook (the webhook notifier lives there). Best-
        // effort: a failed publish shouldn't fail the report.
        if let Err(err) = ctx
            .data::<RedisPool>()?
            .publish(PublishedGameReportMessage::ReportCreated {
                report_id: report.id,
                reporter_id: report.reporter_id,
                reported_user_id: report.reported_user_id,
                reason: report.reason.to_db().to_owned(),
                details: report.details.clone(),
            })
            .await
        {
            tracing::error!("failed to publish game report created message: {err:?}");
        }

        Ok(report)
    }

    /// Resolves a report with an outcome (which feeds the credibility stats). Idempotency is
    /// enforced: a report can only be resolved once.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn resolve_game_report(
        &self,
        ctx: &Context<'_>,
        id: Uuid,
        resolution: GameReportResolution,
        notes: Option<String>,
    ) -> Result<GameReport> {
        let Some(user) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };

        let repo = ctx.data::<GameReportsRepo>()?;
        let report = match repo.resolve_report(id, user.id, resolution, notes).await? {
            Some(report) => report,
            None => {
                return if repo.report_exists(id).await? {
                    Err(graphql_error(
                        "ALREADY_RESOLVED",
                        "That report has already been resolved",
                    ))
                } else {
                    Err(graphql_error("NOT_FOUND", "Report not found"))
                };
            }
        };

        publish_resolution_notifications(ctx, repo, &report, resolution).await;

        Ok(report)
    }

    /// Resolves every still-pending sibling report of `id` (same game + reported player, excluding
    /// `id` itself) with the given resolution — a one-click way to clear the rest of an incident
    /// after handling one report (typically as `Duplicate`). Reporters are notified per sibling
    /// exactly as if each had been resolved individually. Returns how many were resolved.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn resolve_sibling_reports(
        &self,
        ctx: &Context<'_>,
        id: Uuid,
        resolution: GameReportResolution,
        notes: Option<String>,
    ) -> Result<i32> {
        let Some(user) = ctx.data::<Option<CurrentUser>>()? else {
            return Err(graphql_error("UNAUTHORIZED", "Unauthorized"));
        };

        let repo = ctx.data::<GameReportsRepo>()?;
        // Bounded (siblings share one game + target), so resolving one at a time — which keeps the
        // notification behaviour identical to the single-report path — is fine here.
        let mut resolved = 0;
        for sibling_id in repo.pending_sibling_ids(id).await? {
            if let Some(report) = repo
                .resolve_report(sibling_id, user.id, resolution, notes.clone())
                .await?
            {
                publish_resolution_notifications(ctx, repo, &report, resolution).await;
                resolved += 1;
            }
        }

        Ok(resolved)
    }
}

/// Best-effort: after a report is resolved, announce the resolution (so Node can refresh the admin
/// unresolved-report counts) and tell the reporters whose report led to a punishment (see
/// [`GameReportsRepo::reporters_to_notify`] for who that is — the actioned report's reporter plus any
/// duplicate-of-actioned reporters). The resolution has already committed, so nothing here — neither
/// computing recipients nor publishing — may surface as a mutation error, otherwise the client sees a
/// failure for an action that succeeded and a retry hits ALREADY_RESOLVED.
async fn publish_resolution_notifications(
    ctx: &Context<'_>,
    repo: &GameReportsRepo,
    report: &GameReport,
    resolution: GameReportResolution,
) {
    let redis = match ctx.data::<RedisPool>() {
        Ok(redis) => redis,
        Err(err) => {
            tracing::error!("no RedisPool available to publish notification: {err:?}");
            return;
        }
    };

    if let Err(err) = redis
        .publish(PublishedGameReportMessage::ReportResolved {
            report_id: report.id,
        })
        .await
    {
        tracing::error!("failed to publish game report resolved message: {err:?}");
    }

    let reporter_ids = match repo.reporters_to_notify(report, resolution).await {
        Ok(ids) if !ids.is_empty() => ids,
        Ok(_) => return,
        Err(err) => {
            tracing::error!("failed to compute reporters to notify: {err:?}");
            return;
        }
    };

    if let Err(err) = redis
        .publish(PublishedGameReportMessage::ReportActioned { reporter_ids })
        .await
    {
        tracing::error!("failed to publish game report notification: {err:?}");
    }
}

/// Row shape for `game_reports`. `reason`/`resolution` are loaded as raw strings and converted to
/// their enums in [`GameReportsRepo::to_report`].
#[derive(sqlx::FromRow)]
struct DbGameReport {
    id: Uuid,
    game_id: Uuid,
    reporter_id: SbUserId,
    reported_user_id: SbUserId,
    reason: String,
    details: Option<String>,
    game_time_seconds: Option<i32>,
    created_at: DateTime<Utc>,
    resolved_at: Option<DateTime<Utc>>,
    resolver_id: Option<SbUserId>,
    resolution: Option<String>,
    resolution_notes: Option<String>,
}

async fn recent_report_count(conn: &mut PgConnection, reporter_id: SbUserId) -> eyre::Result<i64> {
    let count = sqlx::query_scalar!(
        r#"
            SELECT COUNT(*) AS "count!"
            FROM game_reports
            WHERE reporter_id = $1 AND created_at > NOW() - INTERVAL '1 hour'
        "#,
        reporter_id.0,
    )
    .fetch_one(conn)
    .await
    .wrap_err("Failed to count recent reports")?;
    Ok(count)
}

async fn create_report(
    conn: &mut PgConnection,
    game_id: Uuid,
    reporter_id: SbUserId,
    reported_user_id: SbUserId,
    reason: GameReportReason,
    details: Option<String>,
    game_time_seconds: Option<i32>,
) -> eyre::Result<Option<GameReport>> {
    let row = sqlx::query_as!(
        DbGameReport,
        r#"
            INSERT INTO game_reports
                (game_id, reporter_id, reported_user_id, reason, details, game_time_seconds)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (reporter_id, game_id, reported_user_id) DO NOTHING
            RETURNING id, game_id, reporter_id as "reporter_id: _",
                reported_user_id as "reported_user_id: _", reason, details, game_time_seconds,
                created_at, resolved_at, resolver_id as "resolver_id: _", resolution,
                resolution_notes
        "#,
        game_id,
        reporter_id.0,
        reported_user_id.0,
        reason.to_db(),
        details,
        game_time_seconds,
    )
    .fetch_optional(conn)
    .await
    .wrap_err("Failed to create game report")?;

    row.map(GameReportsRepo::to_report).transpose()
}

pub struct GameReportsRepo {
    db: PgPool,
}

impl GameReportsRepo {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }

    fn to_report(db: DbGameReport) -> eyre::Result<GameReport> {
        Ok(GameReport {
            id: db.id,
            game_id: db.game_id,
            reporter_id: db.reporter_id,
            reported_user_id: db.reported_user_id,
            reason: GameReportReason::from_db(&db.reason)?,
            details: db.details,
            game_time_seconds: db.game_time_seconds,
            created_at: db.created_at,
            resolved_at: db.resolved_at,
            resolver_id: db.resolver_id,
            resolution: db
                .resolution
                .as_deref()
                .map(GameReportResolution::from_db)
                .transpose()?,
            resolution_notes: db.resolution_notes,
        })
    }

    async fn is_reporting_restricted(&self, user_id: SbUserId) -> eyre::Result<bool> {
        let row = sqlx::query_scalar!(
            r#"
                SELECT EXISTS(
                    SELECT 1 FROM user_restrictions
                    WHERE user_id = $1 AND kind = 'reporting'::restriction_kind
                        AND start_time <= NOW() AND end_time > NOW()
                ) AS "exists!"
            "#,
            user_id.0,
        )
        .fetch_one(&self.db)
        .await
        .wrap_err("Failed to check reporting restriction")?;
        Ok(row)
    }

    async fn resolve_report(
        &self,
        id: Uuid,
        resolver_id: SbUserId,
        resolution: GameReportResolution,
        notes: Option<String>,
    ) -> eyre::Result<Option<GameReport>> {
        let row = sqlx::query_as!(
            DbGameReport,
            r#"
                UPDATE game_reports
                SET resolved_at = NOW(), resolver_id = $2, resolution = $3, resolution_notes = $4
                WHERE id = $1 AND resolved_at IS NULL
                RETURNING id, game_id, reporter_id as "reporter_id: _",
                    reported_user_id as "reported_user_id: _", reason, details, game_time_seconds,
                    created_at, resolved_at, resolver_id as "resolver_id: _", resolution,
                    resolution_notes
            "#,
            id,
            resolver_id.0,
            resolution.to_db(),
            notes,
        )
        .fetch_optional(&self.db)
        .await
        .wrap_err("Failed to resolve game report")?;

        row.map(Self::to_report).transpose()
    }

    /// Computes which reporters should be notified that action was taken, for a report that was
    /// just resolved with `resolution`:
    /// - `Actioned`: this report's reporter, plus — only if this is the *first* actioned report for
    ///   this game + target — the reporters of any sibling reports already resolved as `Duplicate`.
    ///   The "first actioned" guard means actioning a second sibling doesn't re-notify the same
    ///   duplicate reporters (they were notified when the first sibling was actioned).
    /// - `Duplicate`: this report's reporter, but only if a sibling report was resolved as
    ///   `Actioned` (so a duplicate of an actioned report gets the same feel-good notification).
    /// - Anything else: nobody.
    ///
    /// The unique `(reporter_id, game_id, reported_user_id)` constraint guarantees each reporter
    /// appears at most once, so the returned ids are already distinct — and the guards above ensure
    /// a given reporter is notified at most once across the whole resolution sequence.
    async fn reporters_to_notify(
        &self,
        report: &GameReport,
        resolution: GameReportResolution,
    ) -> eyre::Result<Vec<SbUserId>> {
        match resolution {
            GameReportResolution::Actioned => sqlx::query_scalar!(
                r#"
                    SELECT reporter_id AS "reporter_id!: SbUserId"
                    FROM game_reports
                    WHERE game_id = $1 AND reported_user_id = $2
                        AND (
                            id = $3
                            OR (
                                resolution = 'duplicate'
                                -- Only fold in duplicate siblings when this is the first actioned
                                -- report; a later actioned sibling would otherwise re-notify them.
                                AND NOT EXISTS (
                                    SELECT 1 FROM game_reports other
                                    WHERE other.game_id = $1 AND other.reported_user_id = $2
                                        AND other.id != $3 AND other.resolution = 'actioned'
                                )
                            )
                        )
                "#,
                report.game_id,
                report.reported_user_id.0,
                report.id,
            )
            .fetch_all(&self.db)
            .await
            .wrap_err("Failed to load reporters to notify"),
            GameReportResolution::Duplicate => {
                let has_actioned_sibling = sqlx::query_scalar!(
                    r#"
                        SELECT EXISTS(
                            SELECT 1 FROM game_reports
                            WHERE game_id = $1 AND reported_user_id = $2
                                AND id != $3 AND resolution = 'actioned'
                        ) AS "exists!"
                    "#,
                    report.game_id,
                    report.reported_user_id.0,
                    report.id,
                )
                .fetch_one(&self.db)
                .await
                .wrap_err("Failed to check for an actioned sibling report")?;
                Ok(if has_actioned_sibling {
                    vec![report.reporter_id]
                } else {
                    Vec::new()
                })
            }
            _ => Ok(Vec::new()),
        }
    }

    /// Loads a user's report history in a fixed number of statements on one connection. Every
    /// statement uses the same `now`, so the windows and the punishment cutoff agree.
    ///
    /// `user_bans.start_time` and `games_users.start_time` are `timestamp without time zone`
    /// holding UTC, so they're converted explicitly before being compared with `now` or with the
    /// `timestamptz` restriction start times.
    async fn load_report_history(&self, user_id: SbUserId) -> eyre::Result<UserReportHistory> {
        let now = Utc::now();
        let window_start = now - chrono::Duration::days(RECENT_WINDOW_DAYS);
        let mut conn = self
            .db
            .acquire()
            .await
            .wrap_err("Failed to acquire a connection")?;

        // The punishment is the player's own (not cascaded from a linked account), already
        // started, whether or not it was later lifted or expired.
        let received = sqlx::query!(
            r#"
                WITH punishment AS (
                    SELECT MAX(started_at) AS punished_at
                    FROM (
                        SELECT start_time AT TIME ZONE 'UTC' AS started_at
                        FROM user_bans
                        WHERE user_id = $1 AND cascaded_from IS NULL
                            AND start_time <= $2::timestamptz AT TIME ZONE 'UTC'
                        UNION ALL
                        SELECT start_time AS started_at
                        FROM user_restrictions
                        WHERE user_id = $1 AND cascaded_from IS NULL AND start_time <= $2
                    ) own
                )
                SELECT
                    (SELECT punished_at FROM punishment) AS "punished_at?: DateTime<Utc>",
                    MAX(created_at) AS "last_report_at?: DateTime<Utc>",
                    COUNT(*) FILTER (WHERE created_at > (SELECT punished_at FROM punishment))
                        AS "since_punishment!",
                    COUNT(*) AS "total!",
                    COUNT(*) FILTER (WHERE resolved_at IS NULL) AS "pending!",
                    COUNT(*) FILTER (WHERE resolution = 'actioned') AS "actioned!",
                    COUNT(*) FILTER (WHERE resolution = 'dismissed') AS "dismissed!",
                    COUNT(*) FILTER (WHERE resolution = 'abusive') AS "abusive!",
                    COUNT(*) FILTER (WHERE resolution = 'duplicate') AS "duplicate!",
                    COUNT(DISTINCT game_id) AS "games!",
                    COUNT(DISTINCT reporter_id) AS "reporters!",
                    COUNT(*) FILTER (WHERE created_at >= $3) AS "recent_total!",
                    COUNT(*) FILTER (WHERE created_at >= $3 AND resolved_at IS NULL)
                        AS "recent_pending!",
                    COUNT(*) FILTER (WHERE created_at >= $3 AND resolution = 'actioned')
                        AS "recent_actioned!",
                    COUNT(*) FILTER (WHERE created_at >= $3 AND resolution = 'dismissed')
                        AS "recent_dismissed!",
                    COUNT(*) FILTER (WHERE created_at >= $3 AND resolution = 'abusive')
                        AS "recent_abusive!",
                    COUNT(*) FILTER (WHERE created_at >= $3 AND resolution = 'duplicate')
                        AS "recent_duplicate!",
                    COUNT(DISTINCT game_id) FILTER (WHERE created_at >= $3) AS "recent_games!",
                    COUNT(DISTINCT reporter_id) FILTER (WHERE created_at >= $3)
                        AS "recent_reporters!"
                FROM game_reports
                WHERE reported_user_id = $1
            "#,
            user_id.0,
            now,
            window_start,
        )
        .fetch_one(&mut *conn)
        .await
        .wrap_err("Failed to load received report counts")?;

        let reason_rows = sqlx::query!(
            r#"
                SELECT reason, COUNT(*) AS "total!"
                FROM game_reports
                WHERE reported_user_id = $1
                GROUP BY reason
            "#,
            user_id.0,
        )
        .fetch_all(&mut *conn)
        .await
        .wrap_err("Failed to load report counts by reason")?
        .into_iter()
        .map(|row| Ok((GameReportReason::from_db(&row.reason)?, row.total)))
        .collect::<eyre::Result<Vec<_>>>()?;

        let reporters = sqlx::query!(
            r#"
                SELECT
                    reporter_id AS "reporter_id!: SbUserId",
                    COUNT(*) AS "total!",
                    COUNT(*) FILTER (WHERE resolved_at IS NULL) AS "pending!",
                    COUNT(*) FILTER (WHERE resolution = 'actioned') AS "actioned!",
                    COUNT(*) FILTER (WHERE resolution = 'dismissed') AS "dismissed!",
                    COUNT(*) FILTER (WHERE resolution = 'abusive') AS "abusive!",
                    COUNT(*) FILTER (WHERE resolution = 'duplicate') AS "duplicate!",
                    MAX(created_at) AS "last_report_at!"
                FROM game_reports
                WHERE reported_user_id = $1
                GROUP BY reporter_id
                ORDER BY COUNT(*) DESC, MAX(created_at) DESC, reporter_id
                LIMIT $2
            "#,
            user_id.0,
            REPORT_HISTORY_REPORTER_LIMIT,
        )
        .fetch_all(&mut *conn)
        .await
        .wrap_err("Failed to load top reporters")?
        .into_iter()
        .map(|row| UserReportHistoryReporter {
            id: report_history_reporter_id(user_id, row.reporter_id),
            reporter_id: row.reporter_id,
            total: row.total,
            pending: row.pending,
            actioned: row.actioned,
            dismissed: row.dismissed,
            abusive: row.abusive,
            duplicate: row.duplicate,
            last_report_at: row.last_report_at,
        })
        .collect();

        let filed = sqlx::query!(
            r#"
                SELECT
                    COUNT(*) AS "total!",
                    COUNT(*) FILTER (WHERE resolution = 'actioned') AS "actioned!",
                    COUNT(*) FILTER (WHERE resolution = 'dismissed') AS "dismissed!",
                    COUNT(*) FILTER (WHERE resolution = 'abusive') AS "abusive!",
                    COUNT(*) FILTER (WHERE resolution = 'duplicate') AS "duplicate!",
                    COUNT(*) FILTER (WHERE resolved_at IS NULL) AS "pending!"
                FROM game_reports
                WHERE reporter_id = $1
            "#,
            user_id.0,
        )
        .fetch_one(&mut *conn)
        .await
        .wrap_err("Failed to load filed report counts")?;

        let played = sqlx::query!(
            r#"
                SELECT
                    COUNT(*) AS "all_time!",
                    COUNT(*) FILTER (WHERE start_time >= $2::timestamptz AT TIME ZONE 'UTC')
                        AS "recent!"
                FROM games_users
                WHERE user_id = $1
            "#,
            user_id.0,
            window_start,
        )
        .fetch_one(&mut *conn)
        .await
        .wrap_err("Failed to count games played")?;

        Ok(UserReportHistory {
            id: report_history_id(user_id),
            user_id,
            recent_days: RECENT_WINDOW_DAYS,
            all_time: UserReportHistoryCounts {
                total: received.total,
                pending: received.pending,
                actioned: received.actioned,
                dismissed: received.dismissed,
                abusive: received.abusive,
                duplicate: received.duplicate,
                games: received.games,
                reporters: received.reporters,
                games_played: played.all_time,
            },
            recent: UserReportHistoryCounts {
                total: received.recent_total,
                pending: received.recent_pending,
                actioned: received.recent_actioned,
                dismissed: received.recent_dismissed,
                abusive: received.recent_abusive,
                duplicate: received.recent_duplicate,
                games: received.recent_games,
                reporters: received.recent_reporters,
                games_played: played.recent,
            },
            by_reason: fill_reason_counts(&reason_rows),
            last_report_at: received.last_report_at,
            since_last_punishment: since_punishment(
                received.punished_at,
                received.since_punishment,
            ),
            reporters,
            filed: GameReportUserStats {
                total: filed.total,
                actioned: filed.actioned,
                dismissed: filed.dismissed,
                abusive: filed.abusive,
                duplicate: filed.duplicate,
                pending: filed.pending,
            },
        })
    }

    async fn load_one(&self, id: Uuid) -> eyre::Result<Option<GameReport>> {
        let row = sqlx::query_as!(
            DbGameReport,
            r#"
                SELECT id, game_id, reporter_id as "reporter_id: _",
                    reported_user_id as "reported_user_id: _", reason, details, game_time_seconds,
                    created_at, resolved_at, resolver_id as "resolver_id: _", resolution,
                    resolution_notes
                FROM game_reports
                WHERE id = $1
            "#,
            id,
        )
        .fetch_optional(&self.db)
        .await
        .wrap_err("Failed to load game report")?;

        row.map(Self::to_report).transpose()
    }

    async fn report_exists(&self, id: Uuid) -> eyre::Result<bool> {
        let exists = sqlx::query_scalar!(
            r#"SELECT EXISTS(SELECT 1 FROM game_reports WHERE id = $1) AS "exists!""#,
            id,
        )
        .fetch_one(&self.db)
        .await
        .wrap_err("Failed to check report existence")?;
        Ok(exists)
    }

    /// Loads the other reports against `reported_user_id` for `game_id`, excluding `exclude_id`,
    /// newest first (the "sibling reports" of a report).
    async fn load_siblings(
        &self,
        game_id: Uuid,
        reported_user_id: SbUserId,
        exclude_id: Uuid,
    ) -> eyre::Result<Vec<GameReport>> {
        let rows = sqlx::query_as!(
            DbGameReport,
            r#"
                SELECT id, game_id, reporter_id as "reporter_id: _",
                    reported_user_id as "reported_user_id: _", reason, details, game_time_seconds,
                    created_at, resolved_at, resolver_id as "resolver_id: _", resolution,
                    resolution_notes
                FROM game_reports
                WHERE game_id = $1 AND reported_user_id = $2 AND id != $3
                ORDER BY created_at DESC
            "#,
            game_id,
            reported_user_id.0,
            exclude_id,
        )
        .fetch_all(&self.db)
        .await
        .wrap_err("Failed to load sibling reports")?;

        rows.into_iter().map(Self::to_report).collect()
    }

    /// Ids of the still-pending sibling reports of `report_id` (same game + target, excluding
    /// itself), for the bulk-resolve action.
    async fn pending_sibling_ids(&self, report_id: Uuid) -> eyre::Result<Vec<Uuid>> {
        let ids = sqlx::query_scalar!(
            r#"
                SELECT s.id
                FROM game_reports s
                JOIN game_reports r ON r.id = $1
                WHERE s.game_id = r.game_id AND s.reported_user_id = r.reported_user_id
                    AND s.id != $1 AND s.resolved_at IS NULL
            "#,
            report_id,
        )
        .fetch_all(&self.db)
        .await
        .wrap_err("Failed to load pending sibling reports")?;
        Ok(ids)
    }

    /// Keyset-paginated report list. Ordering is always newest-first; `inverted` (backward
    /// pagination via `last`/`before`) fetches the window closest to the `before` cursor and then
    /// re-orders it to match. Returns `(has_prev_page, has_next_page, reports)`.
    async fn load_many(
        &self,
        filter: &ReportListFilter,
        after: Option<Uuid>,
        before: Option<Uuid>,
        count: usize,
        inverted: bool,
    ) -> eyre::Result<(bool, bool, Vec<GameReport>)> {
        let mut builder = QueryBuilder::new(
            r#"
                SELECT id, game_id, reporter_id, reported_user_id, reason, details,
                    game_time_seconds, created_at, resolved_at, resolver_id, resolution,
                    resolution_notes
                FROM game_reports
                WHERE true
            "#,
        );

        push_filter_conditions(&mut builder, filter);
        // Keyset cursors: "after" walks to older rows, "before" to newer ones. Compared as
        // (created_at, id) tuples so identical timestamps still page deterministically.
        if let Some(after) = after {
            builder.push(
                " AND (created_at, id) < (SELECT created_at, id FROM game_reports WHERE id = ",
            );
            builder.push_bind(after);
            builder.push(")");
        }
        if let Some(before) = before {
            builder.push(
                " AND (created_at, id) > (SELECT created_at, id FROM game_reports WHERE id = ",
            );
            builder.push_bind(before);
            builder.push(")");
        }

        // For backward pagination fetch the window nearest the cursor (ASC), then re-sort below.
        if inverted {
            builder.push(" ORDER BY created_at ASC, id ASC LIMIT ");
        } else {
            builder.push(" ORDER BY created_at DESC, id DESC LIMIT ");
        }
        builder.push_bind(count as i64 + 1);

        let mut rows: Vec<DbGameReport> = builder
            .build_query_as()
            .fetch_all(&self.db)
            .await
            .wrap_err("Failed to load game reports")?;

        // The extra (count + 1)th row is the sentinel telling us more exist in the fetch direction.
        let has_extra = rows.len() > count;
        if has_extra {
            rows.truncate(count);
        }
        if inverted {
            rows.reverse();
        }

        let (has_prev_page, has_next_page) = if inverted {
            (has_extra, before.is_some())
        } else {
            (after.is_some(), has_extra)
        };

        let reports = rows
            .into_iter()
            .map(Self::to_report)
            .collect::<eyre::Result<Vec<_>>>()?;
        Ok((has_prev_page, has_next_page, reports))
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut acc, b| {
            let _ = write!(acc, "{b:02x}");
            acc
        })
}

/// Batches the best-(longest-)replay lookup for the `replay` field across the reports in a
/// request, keyed by game id, so a list of reports resolves it with one grouped query instead of
/// one per row (per AGENTS.md's no-per-item-fan-out rule). Yields `(replay_file_id, hash)`.
pub struct BestReplayLoader {
    db: PgPool,
}

impl BestReplayLoader {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }
}

impl Loader<Uuid> for BestReplayLoader {
    type Value = (Uuid, Vec<u8>);
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[Uuid]) -> Result<HashMap<Uuid, Self::Value>> {
        let rows = sqlx::query!(
            r#"
                SELECT DISTINCT ON (gu.game_id)
                    gu.game_id AS "game_id!", rf.id AS "id!", rf.hash AS "hash!"
                FROM replay_files rf
                JOIN games_users gu ON gu.replay_file_id = rf.id
                WHERE gu.game_id = ANY($1)
                ORDER BY gu.game_id, (rf.header->>'frames')::int DESC NULLS LAST
            "#,
            keys,
        )
        .fetch_all(&self.db)
        .await?;
        Ok(rows
            .into_iter()
            .map(|r| (r.game_id, (r.id, r.hash)))
            .collect())
    }
}

/// A user's report-credibility stats in both roles, loaded together.
#[derive(Clone, Default)]
pub struct UserReportStats {
    as_reporter: GameReportUserStats,
    as_reported: GameReportUserStats,
}

/// Batches `reporterStats` / `reportedUserStats` across the reports in a request so the list view
/// resolves them with two grouped queries instead of one query per row (per AGENTS.md's
/// no-per-item-fan-out rule).
pub struct GameReportStatsLoader {
    db: PgPool,
}

impl GameReportStatsLoader {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }
}

impl Loader<SbUserId> for GameReportStatsLoader {
    type Value = UserReportStats;
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[SbUserId]) -> Result<HashMap<SbUserId, UserReportStats>> {
        let mut stats: HashMap<SbUserId, UserReportStats> = HashMap::new();

        let reporter_rows = sqlx::query!(
            r#"
                SELECT
                    reporter_id AS "user_id!: SbUserId",
                    COUNT(*) AS "total!",
                    COUNT(*) FILTER (WHERE resolution = 'actioned') AS "actioned!",
                    COUNT(*) FILTER (WHERE resolution = 'dismissed') AS "dismissed!",
                    COUNT(*) FILTER (WHERE resolution = 'abusive') AS "abusive!",
                    COUNT(*) FILTER (WHERE resolution = 'duplicate') AS "duplicate!",
                    COUNT(*) FILTER (WHERE resolved_at IS NULL) AS "pending!"
                FROM game_reports
                WHERE reporter_id = ANY($1)
                GROUP BY reporter_id
            "#,
            keys as _,
        )
        .fetch_all(&self.db)
        .await?;
        for row in reporter_rows {
            stats.entry(row.user_id).or_default().as_reporter = GameReportUserStats {
                total: row.total,
                actioned: row.actioned,
                dismissed: row.dismissed,
                abusive: row.abusive,
                duplicate: row.duplicate,
                pending: row.pending,
            };
        }

        let reported_rows = sqlx::query!(
            r#"
                SELECT
                    reported_user_id AS "user_id!: SbUserId",
                    COUNT(*) AS "total!",
                    COUNT(*) FILTER (WHERE resolution = 'actioned') AS "actioned!",
                    COUNT(*) FILTER (WHERE resolution = 'dismissed') AS "dismissed!",
                    COUNT(*) FILTER (WHERE resolution = 'abusive') AS "abusive!",
                    COUNT(*) FILTER (WHERE resolution = 'duplicate') AS "duplicate!",
                    COUNT(*) FILTER (WHERE resolved_at IS NULL) AS "pending!"
                FROM game_reports
                WHERE reported_user_id = ANY($1)
                GROUP BY reported_user_id
            "#,
            keys as _,
        )
        .fetch_all(&self.db)
        .await?;
        for row in reported_rows {
            stats.entry(row.user_id).or_default().as_reported = GameReportUserStats {
                total: row.total,
                actioned: row.actioned,
                dismissed: row.dismissed,
                abusive: row.abusive,
                duplicate: row.duplicate,
                pending: row.pending,
            };
        }

        Ok(stats)
    }
}

#[cfg(test)]
mod tests {
    use sqlx::{Postgres, QueryBuilder};

    use chrono::{TimeZone, Utc};

    use super::{
        GameReportReason, GameReportResolution, ReportListFilter, UserReportReasonCount,
        fill_reason_counts, push_filter_conditions, report_history_id, report_history_reporter_id,
        since_punishment,
    };
    use crate::users::SbUserId;

    fn conditions(filter: ReportListFilter) -> String {
        let mut builder: QueryBuilder<Postgres> = QueryBuilder::new("WHERE true");
        push_filter_conditions(&mut builder, &filter);
        builder.sql().as_str().to_string()
    }

    #[test]
    fn no_filter_is_unresolved_only() {
        assert_eq!(
            conditions(ReportListFilter::default()),
            "WHERE true AND resolved_at IS NULL"
        );
    }

    #[test]
    fn include_resolved_drops_resolved_condition() {
        let filter = ReportListFilter {
            include_resolved: true,
            ..Default::default()
        };
        assert_eq!(conditions(filter), "WHERE true");
    }

    #[test]
    fn reported_user_alone() {
        let filter = ReportListFilter {
            reported_user_id: Some(SbUserId(5)),
            ..Default::default()
        };
        assert_eq!(
            conditions(filter),
            "WHERE true AND resolved_at IS NULL AND reported_user_id = $1"
        );
    }

    #[test]
    fn reporter_alone() {
        let filter = ReportListFilter {
            reporter_id: Some(SbUserId(5)),
            ..Default::default()
        };
        assert_eq!(
            conditions(filter),
            "WHERE true AND resolved_at IS NULL AND reporter_id = $1"
        );
    }

    #[test]
    fn reason_alone() {
        let filter = ReportListFilter {
            reason: Some(GameReportReason::Cheating),
            ..Default::default()
        };
        assert_eq!(
            conditions(filter),
            "WHERE true AND resolved_at IS NULL AND reason = $1"
        );
    }

    #[test]
    fn resolution_alone_skips_unresolved_condition() {
        let filter = ReportListFilter {
            resolution: Some(GameReportResolution::Dismissed),
            ..Default::default()
        };
        assert_eq!(conditions(filter), "WHERE true AND resolution = $1");
    }

    #[test]
    fn all_filters_combine_in_order() {
        let filter = ReportListFilter {
            include_resolved: false,
            reported_user_id: Some(SbUserId(1)),
            reporter_id: Some(SbUserId(2)),
            reason: Some(GameReportReason::Griefing),
            resolution: Some(GameReportResolution::Abusive),
        };
        assert_eq!(
            conditions(filter),
            "WHERE true AND reported_user_id = $1 AND reporter_id = $2 AND reason = $3 \
             AND resolution = $4"
        );
    }

    #[test]
    fn all_filters_with_include_resolved() {
        let filter = ReportListFilter {
            include_resolved: true,
            reported_user_id: Some(SbUserId(1)),
            reporter_id: Some(SbUserId(2)),
            reason: Some(GameReportReason::Other),
            resolution: Some(GameReportResolution::Duplicate),
        };
        assert_eq!(
            conditions(filter),
            "WHERE true AND reported_user_id = $1 AND reporter_id = $2 AND reason = $3 \
             AND resolution = $4"
        );
    }

    #[test]
    fn reason_counts_are_zero_filled_in_declaration_order() {
        let counts = fill_reason_counts(&[
            (GameReportReason::Other, 2),
            (GameReportReason::Cheating, 7),
        ]);
        let expected: Vec<_> = [
            (GameReportReason::Cheating, 7),
            (GameReportReason::Abandoning, 0),
            (GameReportReason::Griefing, 0),
            (GameReportReason::AbusiveChat, 0),
            (GameReportReason::Other, 2),
        ]
        .into_iter()
        .map(|(reason, total)| UserReportReasonCount { reason, total })
        .collect();
        assert_eq!(counts, expected);
    }

    #[test]
    fn reason_counts_for_no_rows_are_all_zero() {
        let counts = fill_reason_counts(&[]);
        assert_eq!(counts.len(), GameReportReason::ALL.len());
        assert!(counts.iter().all(|c| c.total == 0));
    }

    #[test]
    fn reason_list_has_distinct_reasons() {
        let mut db_names: Vec<_> = GameReportReason::ALL.iter().map(|r| r.to_db()).collect();
        db_names.sort_unstable();
        db_names.dedup();
        assert_eq!(db_names.len(), GameReportReason::ALL.len());
    }

    #[test]
    fn since_punishment_is_absent_without_a_punishment() {
        assert_eq!(since_punishment(None, 4), None);
    }

    #[test]
    fn since_punishment_carries_time_and_count() {
        let at = Utc.with_ymd_and_hms(2026, 1, 2, 3, 4, 5).unwrap();
        let result = since_punishment(Some(at), 3).unwrap();
        assert_eq!(result.punished_at, at);
        assert_eq!(result.reports, 3);
    }

    #[test]
    fn history_ids_are_namespaced() {
        assert_eq!(report_history_id(SbUserId(12)), "report-history:12");
        assert_eq!(
            report_history_reporter_id(SbUserId(12), SbUserId(34)),
            "report-history-reporter:12:34"
        );
    }
}
