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
        let Some(replay) = ctx
            .data::<DataLoader<BestReplayLoader>>()?
            .load_one(self.game_id)
            .await?
        else {
            return Ok(None);
        };

        let download_filename = format!("shieldbattery-{}.rep", self.game_id);
        Ok(Some(
            GameReportReplay::sign(ctx.data::<FileStore>()?, replay, &download_filename).await?,
        ))
    }

    /// Every replay uploaded for this game, longest first, each with who uploaded it, so the admin
    /// UI can build the game's chat transcript from one replay per side. Guarded directly (see
    /// `replay`) so the signed URLs aren't reachable off the unguarded `report_game` mutation
    /// response. Detail-view only (the list view doesn't select it), so no batching.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn replays(&self, ctx: &Context<'_>) -> Result<Vec<GameReportReplay>> {
        let replays = ctx
            .data::<GameReportsRepo>()?
            .load_replays(self.game_id)
            .await?;
        let file_store = ctx.data::<FileStore>()?;
        let mut result = Vec::with_capacity(replays.len());
        for replay in replays {
            // Several players' replays of one game are offered together, so each download is named
            // after its uploader to keep them apart.
            let download_filename = format!(
                "shieldbattery-{}-{}.rep",
                self.game_id, replay.uploaded_by_user_id.0
            );
            result.push(GameReportReplay::sign(file_store, replay, &download_filename).await?);
        }
        Ok(result)
    }

    /// The chat sent during this game's matchmaking race draft, in the order it was sent. Empty if
    /// the game had no draft. Guarded directly (see `replay`): draft chat only ever reached each
    /// sender's own team, so a reporter must not be able to read the other team's off the
    /// unguarded `report_game` mutation response. Detail-view only, so no batching.
    #[graphql(guard = RequiredPermission::ManageGameReports)]
    async fn draft_messages(&self, ctx: &Context<'_>) -> Result<Vec<GameReportDraftMessage>> {
        ctx.data::<GameReportsRepo>()?
            .load_draft_messages(self.game_id)
            .await
            .map_err(Into::into)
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
    /// The player whose upload this replay is, per the game's `games_users` row (not the replay
    /// file's own uploader, since identical files from several players are stored once).
    pub uploaded_by_user_id: SbUserId,
    /// The replay's length in game frames, from its header. Null if the header didn't have it.
    pub frames: Option<i32>,
}

impl GameReportReplay {
    /// Mints a signed download URL for `replay`, offered for download as `download_filename`.
    async fn sign(
        file_store: &FileStore,
        replay: DbGameReplay,
        download_filename: &str,
    ) -> eyre::Result<Self> {
        let url = file_store
            .signed_url_with_disposition(
                &format!("replays/{}.rep", replay.id),
                download_filename,
                REPLAY_URL_EXPIRY,
            )
            .await?;
        Ok(Self {
            replay_file_id: replay.id,
            hash: hex_encode(&replay.hash),
            url,
            uploaded_by_user_id: replay.uploaded_by_user_id,
            frames: replay.frames,
        })
    }
}

/// A replay file uploaded for a game, before its download URL is signed.
#[derive(Clone)]
pub struct DbGameReplay {
    id: Uuid,
    hash: Vec<u8>,
    uploaded_by_user_id: SbUserId,
    frames: Option<i32>,
}

/// A chat message sent during a matchmaking game's race draft. Draft chat only reaches the sender's
/// own team.
#[derive(SimpleObject)]
pub struct GameReportDraftMessage {
    /// Identifies the message: its game and its position in that game's draft.
    pub id: String,
    pub user_id: SbUserId,
    pub sent_at: DateTime<Utc>,
    pub text: String,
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

    /// Loads every replay uploaded for `game_id`, longest first, each with the player whose upload
    /// it is.
    async fn load_replays(&self, game_id: Uuid) -> eyre::Result<Vec<DbGameReplay>> {
        let replays = sqlx::query_as!(
            DbGameReplay,
            r#"
                SELECT rf.id AS "id!", rf.hash AS "hash!",
                    gu.user_id AS "uploaded_by_user_id!: SbUserId",
                    (rf.header->>'frames')::int AS frames
                FROM replay_files rf
                JOIN games_users gu ON gu.replay_file_id = rf.id
                WHERE gu.game_id = $1
                ORDER BY (rf.header->>'frames')::int DESC NULLS LAST
            "#,
            game_id,
        )
        .fetch_all(&self.db)
        .await
        .wrap_err("Failed to load the game's replays")?;
        Ok(replays)
    }

    /// Loads the chat sent during `game_id`'s race draft, in the order it was sent.
    async fn load_draft_messages(
        &self,
        game_id: Uuid,
    ) -> eyre::Result<Vec<GameReportDraftMessage>> {
        let rows = sqlx::query!(
            r#"
                SELECT seq, user_id AS "user_id: SbUserId", sent_at, text
                FROM matchmaking_draft_messages
                WHERE game_id = $1
                ORDER BY seq
            "#,
            game_id,
        )
        .fetch_all(&self.db)
        .await
        .wrap_err("Failed to load the game's draft messages")?;
        Ok(rows
            .into_iter()
            .map(|r| GameReportDraftMessage {
                id: format!("draft-message:{game_id}:{}", r.seq),
                user_id: r.user_id,
                sent_at: r.sent_at,
                text: r.text,
            })
            .collect())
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
/// one per row (per AGENTS.md's no-per-item-fan-out rule).
pub struct BestReplayLoader {
    db: PgPool,
}

impl BestReplayLoader {
    pub fn new(db: PgPool) -> Self {
        Self { db }
    }
}

impl Loader<Uuid> for BestReplayLoader {
    type Value = DbGameReplay;
    type Error = async_graphql::Error;

    async fn load(&self, keys: &[Uuid]) -> Result<HashMap<Uuid, Self::Value>> {
        let rows = sqlx::query!(
            r#"
                SELECT DISTINCT ON (gu.game_id)
                    gu.game_id AS "game_id!", rf.id AS "id!", rf.hash AS "hash!",
                    gu.user_id AS "uploaded_by_user_id!: SbUserId",
                    (rf.header->>'frames')::int AS frames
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
            .map(|r| {
                (
                    r.game_id,
                    DbGameReplay {
                        id: r.id,
                        hash: r.hash,
                        uploaded_by_user_id: r.uploaded_by_user_id,
                        frames: r.frames,
                    },
                )
            })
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

    use super::{GameReportReason, GameReportResolution, ReportListFilter, push_filter_conditions};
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
}
