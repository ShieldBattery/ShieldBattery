use crate::games::Race;
use crate::matchmaking::backbone::{BackboneRttTable, ServedPairRtt, parse_served_backbone_rtts};
use crate::matchmaking::config::MatchmakerConfig;
use crate::matchmaking::matchmaker::{
    AlternateRaceRating, Matchmaker, Player, PlayerModeRating, QueueEntry, RandomQueueSelector,
    RecentOpponent,
};
use crate::matchmaking::rating_distribution::RatingDistribution;
use crate::matchmaking::{
    MatchFoundMessage, MatchedPlayer, MatchmakingType, PublishedMatchmakingMessage,
    RsMatchmakerErrorCode, metrics,
};
use crate::redis::RedisPool;
use crate::state::AppState;
use crate::users::SbUserId;
use arc_swap::ArcSwap;
use axum::extract::{Path, Query};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{delete, get};
use axum::{Json, Router, extract::State, routing::post};
use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use color_eyre::eyre::{self, Context as _, eyre};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::time::MissedTickBehavior;
use uuid::Uuid;

use super::matchmaker::MatchmakerError;

/// How many times to attempt publishing a formed match to Redis before treating the failure as
/// fatal. A formed match has already been removed from the queue, so a few quick retries are worth
/// it to ride out a transient Redis blip before resorting to the process exit in
/// [publish_match_or_exit].
const MAX_PUBLISH_ATTEMPTS: u32 = 3;

/// Delay between the publish attempts counted by [MAX_PUBLISH_ATTEMPTS].
const PUBLISH_RETRY_DELAY: Duration = Duration::from_millis(200);

/// How often [run_backbone_fetch_loop] polls the coordinator's `GET /regions` for the served backbone
/// RTT table. Backbone RTTs are stable, so a coarse cadence is plenty.
const BACKBONE_FETCH_INTERVAL: Duration = Duration::from_mins(5);

/// Per-request timeout for the coordinator `GET /regions` fetch, so a hung coordinator can't stall a
/// fetch (and therefore the loop) indefinitely.
const BACKBONE_FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// How often [run_rating_distribution_refresh_loop] reloads the active-player rating snapshot. The
/// query reads only the current season's rows, so a short interval is cheap.
const RATING_DISTRIBUTION_REFRESH_INTERVAL: Duration = Duration::from_mins(5);

#[derive(Serialize)]
struct ApiError {
    code: RsMatchmakerErrorCode,
    message: &'static str,
}

impl IntoResponse for MatchmakerError {
    fn into_response(self) -> axum::response::Response {
        let (status, error) = match self {
            MatchmakerError::AlreadyInQueue(_) => (
                StatusCode::CONFLICT,
                ApiError {
                    code: RsMatchmakerErrorCode::AlreadyInQueue,
                    message: "Player is already in the queue",
                },
            ),
            MatchmakerError::NoModesSelected => (
                StatusCode::BAD_REQUEST,
                ApiError {
                    code: RsMatchmakerErrorCode::NoModesSelected,
                    message: "Must queue for at least one mode",
                },
            ),
        };
        (status, Json(error)).into_response()
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayerModeRatingDto {
    mode: MatchmakingType,
    rating: f32,
    uncertainty: Option<f32>,
    /// The race the player queued as.
    #[serde(default)]
    race: Option<Race>,
    /// The race the player switches to in a 1v1 mirror, with its rating, if they've asked to.
    #[serde(default)]
    alternate: Option<AlternateRaceRatingDto>,
    /// Positive map selections for this mode, present only for "pick" modes. Used by the matchmaker
    /// to require that matched players share at least one map. `None`/absent for veto/fixed modes.
    #[serde(default)]
    map_selections: Option<Vec<String>>,
    /// Opponents from the player's recent games in this mode, used to discourage rematches.
    #[serde(default)]
    recent_opponents: Vec<RecentOpponentDto>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct AlternateRaceRatingDto {
    race: Race,
    rating: f32,
    uncertainty: Option<f32>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentOpponentDto {
    user_id: usize,
    /// How long before the player queued that game started.
    seconds_ago: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct QueueRequest {
    id: usize,
    /// Per-mode ratings. One entry per queued mode; the set of modes the player queues for is
    /// derived from these entries.
    mode_ratings: Vec<PlayerModeRatingDto>,
    /// The game server region this player asked to home in, if any. Combined with `rtt_ms` and the
    /// backbone table to estimate a candidate match's latency. Absent for players with no
    /// coordinator-configured regions (dev loopback), which contribute no latency signal.
    #[serde(default)]
    region: Option<String>,
    /// The player's measured round-trip time (ms) to `region`. Present only alongside `region`.
    #[serde(default)]
    rtt_ms: Option<f32>,
    /// Node.js's id for the search this request queues, echoed back with any match formed from it.
    search_id: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RequeueRequest {
    ticket: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct QueueTicket {
    id: usize,
    /// Per-mode ratings preserved from queue time; used to reconstruct Player (and its queued
    /// modes) on requeue.
    mode_ratings: Vec<PlayerModeRatingDto>,
    queue_time: u64,
    /// Region and measured rtt preserved from queue time. Reused as-is on requeue rather than
    /// re-measured (a requeue is rare and the values are still a good estimate).
    #[serde(default)]
    region: Option<String>,
    #[serde(default)]
    rtt_ms: Option<f32>,
    /// The search the player was queued for, which a requeue continues.
    search_id: String,
    process_token: Uuid,
}

type SharedMatchmaker = Arc<Mutex<Matchmaker<RandomQueueSelector>>>;

#[derive(Clone)]
struct MatchmakingApiState {
    matchmaker: SharedMatchmaker,
    /// The live, swappable matchmaker configuration. The search loop reads it each tick and pushes
    /// it into the matchmaker, so an admin edit (which replaces the pointee — separate change) takes
    /// effect without a restart.
    config: Arc<ArcSwap<MatchmakerConfig>>,
    /// The live, swappable backbone RTT table, refreshed by [run_backbone_fetch_loop] when a
    /// coordinator is configured. The search loop reads it each tick and pushes it into the
    /// matchmaker (mirroring `config`), so a refreshed served table takes effect without a restart.
    backbone: Arc<ArcSwap<BackboneRttTable>>,
    rating_distribution: Arc<ArcSwap<RatingDistribution>>,
    process_token: Uuid,
}

/// Locks the shared matchmaker, recovering the guard even if a previous holder panicked and
/// poisoned the mutex. A poisoned lock means some operation panicked mid-mutation, but the queue's
/// data is still structurally valid (worst case one queue entry is in an odd state), so it's far
/// better to keep matching than to cascade a single panic into every future request.
fn lock_matchmaker(
    matchmaker: &SharedMatchmaker,
) -> std::sync::MutexGuard<'_, Matchmaker<RandomQueueSelector>> {
    let wait_start = Instant::now();
    let guard = matchmaker
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    metrics::record_lock_wait_duration(wait_start.elapsed());
    guard
}

/// Builds a [`Player`] from the per-mode DTOs received over the wire (or restored from a ticket),
/// splitting them into the rating, positive-map-selection and recent-opponent maps. Recent games are
/// placed relative to `queued_at`, the time the player entered the queue.
fn build_player(
    id: usize,
    mode_ratings: Vec<PlayerModeRatingDto>,
    region: Option<String>,
    rtt_ms: Option<f32>,
    queued_at: Instant,
    search_id: String,
) -> Player {
    let mut ratings = HashMap::new();
    let mut map_selections = HashMap::new();
    let mut recent_opponents = HashMap::new();
    for r in mode_ratings {
        let opponents = r
            .recent_opponents
            .iter()
            .filter(|o| o.seconds_ago.is_finite() && o.seconds_ago >= 0.0)
            // A game too old to place on this clock is too old to matter.
            .filter_map(|o| {
                queued_at
                    .checked_sub(Duration::from_secs_f64(o.seconds_ago))
                    .map(|played_at| RecentOpponent {
                        id: o.user_id,
                        played_at,
                    })
            })
            .collect::<Vec<_>>();
        if !opponents.is_empty() {
            recent_opponents.insert(r.mode, opponents);
        }
        ratings.insert(
            r.mode,
            PlayerModeRating {
                rating: r.rating,
                uncertainty: r.uncertainty,
                race: r.race,
                alternate: r.alternate.map(|a| AlternateRaceRating {
                    race: a.race,
                    rating: a.rating,
                    uncertainty: a.uncertainty,
                }),
            },
        );
        if let Some(maps) = r.map_selections {
            map_selections.insert(r.mode, maps);
        }
    }
    Player {
        id,
        ratings,
        map_selections,
        region,
        rtt_ms,
        recent_opponents,
        search_id,
    }
}

fn build_ticket(entry: &QueueEntry, process_token: &Uuid, matchmaker_start: Instant) -> String {
    let ticket = QueueTicket {
        id: entry.player.id,
        mode_ratings: entry
            .player
            .ratings
            .iter()
            .map(|(&mode, &r)| PlayerModeRatingDto {
                mode,
                rating: r.rating,
                uncertainty: r.uncertainty,
                race: r.race,
                alternate: r.alternate.map(|a| AlternateRaceRatingDto {
                    race: a.race,
                    rating: a.rating,
                    uncertainty: a.uncertainty,
                }),
                map_selections: entry.player.map_selections.get(&mode).cloned(),
                recent_opponents: entry
                    .player
                    .recent_opponents
                    .get(&mode)
                    .into_iter()
                    .flatten()
                    .map(|o| RecentOpponentDto {
                        user_id: o.id,
                        seconds_ago: entry
                            .queue_time
                            .saturating_duration_since(o.played_at)
                            .as_secs_f64(),
                    })
                    .collect(),
            })
            .collect(),
        region: entry.player.region.clone(),
        rtt_ms: entry.player.rtt_ms,
        search_id: entry.player.search_id.clone(),
        queue_time: entry
            .queue_time
            .duration_since(matchmaker_start)
            .as_millis() as u64,
        process_token: *process_token,
    };
    let json = serde_json::to_vec(&ticket).expect("QueueTicket serialization is infallible");
    BASE64_STANDARD.encode(&json)
}

/// Supervises [search_loop], restarting it if it ever panics. The search loop is the only thing
/// that forms matches, so if it died silently the `/matchmaker/token` endpoint would keep answering
/// and Node.js would never notice that matches had stopped forming.
async fn supervise_search_loop(state: MatchmakingApiState, redis_pool: RedisPool) {
    loop {
        let handle = tokio::spawn(search_loop(state.clone(), redis_pool.clone()));
        match handle.await {
            Ok(()) => {
                // search_loop never returns under normal operation, so reaching here is unexpected.
                tracing::error!("matchmaker search loop exited unexpectedly; not restarting");
                break;
            }
            Err(e) if e.is_panic() => {
                tracing::error!("matchmaker search loop panicked, restarting: {e:?}");
                // Brief delay so a tight panic loop can't peg the CPU.
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            Err(e) => {
                // Task was cancelled — nothing more we can do.
                tracing::error!("matchmaker search loop task failed: {e:?}");
                break;
            }
        }
    }
}

async fn search_loop(state: MatchmakingApiState, redis_pool: RedisPool) {
    // Capture the epoch once — it never changes for the lifetime of this process.
    let matchmaker_start = lock_matchmaker(&state.matchmaker).start();

    // The search cadence starts from the current config and hot-reloads like the other knobs: the
    // timer is rebuilt below whenever an admin changes `search_interval`.
    let mut search_interval = state.config.load().search_interval;
    let mut interval = tokio::time::interval(search_interval);
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    // The first tick fires immediately; skip it so the first real search happens after one interval.
    interval.tick().await;

    loop {
        interval.tick().await;

        let tick_start = Instant::now();

        // Load the config once for this tick. If the cadence changed, rebuild the timer so
        // `searchIntervalSeconds` takes effect without a restart, like the formula/threshold knobs.
        let config = state.config.load_full();
        if config.search_interval != search_interval {
            search_interval = config.search_interval;
            interval = tokio::time::interval(search_interval);
            interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
            // Drop the immediate first tick so the new cadence applies from the next iteration.
            interval.tick().await;
        }

        // Proposal ordering, conflict resolution, and removal are one state transition, so a
        // cancel/requeue cannot interleave with claiming.
        let backbone = state.backbone.load_full();
        let rating_distribution = state.rating_distribution.load_full();
        let result = {
            let mut matchmaker = lock_matchmaker(&state.matchmaker);
            matchmaker.set_rating_distribution(rating_distribution);
            matchmaker.run_tick(tick_start, config, backbone)
        };
        metrics::sample_queue_state(&result.queue_before_matching);
        metrics::record_search_stats(&result.search_stats);
        let selected = result.matches;

        metrics::record_search_tick_duration(tick_start.elapsed());

        if selected.is_empty() {
            continue;
        }

        // Publish one event per selected match
        for m in selected {
            metrics::record_match_formed(&m, tick_start);

            let make_matched_player = |entry: &QueueEntry| MatchedPlayer {
                id: SbUserId::from(entry.player.id as i32),
                ticket: build_ticket(entry, &state.process_token, matchmaker_start),
                search_id: entry.player.search_id.clone(),
            };

            let event = PublishedMatchmakingMessage::MatchFound(MatchFoundMessage {
                mode: m.mode,
                team_a: m.team_a.iter().map(make_matched_player).collect(),
                team_b: m.team_b.iter().map(make_matched_player).collect(),
                quality: m.quality,
                skill_variance: m.skill_variance,
                rating_variance_multiplier: m.rating_variance_multiplier,
                win_probability: m.win_probability,
                team_a_rating: m.team_a_rating,
                team_b_rating: m.team_b_rating,
                max_latency: m.max_latency,
                rematch_penalty: m.rematch_penalty,
                alternate_race_user_id: m.alternate_race_player.map(|id| SbUserId::from(id as i32)),
            });

            publish_match_or_exit(&redis_pool, event).await;
        }
    }
}

/// Publishes a formed-match event to Redis, retrying briefly before giving up. If every attempt
/// fails, the match is irrecoverably lost: its players were already removed from the queue (so the
/// search loop won't re-form their match) but Node.js never learned of the match, so they would
/// believe they are still searching forever.
///
/// Rather than strand them, we exit the process. The `restart: unless-stopped` policy brings
/// server-rs back with a fresh `process_token`, which the Node.js watchdog detects (token change,
/// or the unreachable window during the restart) and uses to eject — and surface a failure to —
/// every searching player, including the ones from this lost match. They can then immediately
/// requeue. This is drastic, but a persistent inability to reach Redis means matchmaking can't
/// function anyway, and a clean restart is the only way to restore consistency between the Rust
/// queue and Node.js.
///
/// NOTE: this must exit the *process*, not panic. A panic here is caught by [supervise_search_loop]
/// and only restarts the search task within the same process, leaving `process_token` unchanged —
/// so the watchdog would never fire and the stranded players would stay stranded.
async fn publish_match_or_exit(redis_pool: &RedisPool, event: PublishedMatchmakingMessage) {
    for attempt in 1..=MAX_PUBLISH_ATTEMPTS {
        match redis_pool.publish(event.clone()).await {
            Ok(()) => return,
            Err(e) => {
                tracing::error!(
                    "Failed to publish match event to Redis \
                     (attempt {attempt}/{MAX_PUBLISH_ATTEMPTS}): {e:?}"
                );
                if attempt < MAX_PUBLISH_ATTEMPTS {
                    tokio::time::sleep(PUBLISH_RETRY_DELAY).await;
                }
            }
        }
    }

    tracing::error!(
        "Exhausted all attempts to publish a formed match to Redis; exiting so the process \
         restarts with a fresh token and stranded players are ejected by the Node.js watchdog."
    );
    // std::process::exit skips the periodic/Drop-based Datadog flush, so force the log above out to
    // Datadog (stdout already has it synchronously) before terminating.
    crate::telemetry::flush_datadog_logs().await;
    std::process::exit(1);
}

/// Loads the active-player rating snapshot at startup and every
/// [RATING_DISTRIBUTION_REFRESH_INTERVAL] after, without holding the queue mutex. A failed load
/// keeps the last successful snapshot.
async fn run_rating_distribution_refresh_loop(
    db_pool: PgPool,
    distribution: Arc<ArcSwap<RatingDistribution>>,
) {
    let mut interval = tokio::time::interval(RATING_DISTRIBUTION_REFRESH_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut was_failing = false;
    loop {
        interval.tick().await;
        was_failing = apply_rating_distribution_result(
            RatingDistribution::load(&db_pool).await,
            &distribution,
            was_failing,
        );
    }
}

fn apply_rating_distribution_result(
    result: eyre::Result<RatingDistribution>,
    distribution: &ArcSwap<RatingDistribution>,
    was_failing: bool,
) -> bool {
    match result {
        Ok(snapshot) => {
            metrics::record_rating_distribution(&snapshot);
            distribution.store(Arc::new(snapshot));
            if was_failing {
                tracing::info!("active rating distribution refresh recovered");
            }
            false
        }
        Err(e) => {
            if !was_failing {
                tracing::error!(
                    "active rating distribution refresh failed, retaining last snapshot: {e:?}"
                );
            }
            true
        }
    }
}

/// Periodically fetches the rp2 coordinator's served backbone RTT table and swaps the composed
/// (served-base + operator-override) table into `backbone`. Runs an immediate fetch at startup, then
/// one every [BACKBONE_FETCH_INTERVAL]. A failed fetch keeps the current table; the error is logged
/// only when the loop transitions between working and failing (tracked by `was_failing`), so a
/// sustained outage doesn't spam a line per tick. Only spawned when a coordinator URL is configured;
/// it runs for the lifetime of the process (dropped when the process exits, like the search loop).
async fn run_backbone_fetch_loop(
    coordinator_url: String,
    override_table: BackboneRttTable,
    backbone: Arc<ArcSwap<BackboneRttTable>>,
) {
    let client = reqwest::Client::new();
    let regions_url = format!("{}/regions", coordinator_url.trim_end_matches('/'));
    // The first tick of a fresh interval fires immediately, giving the startup fetch for free.
    let mut interval = tokio::time::interval(BACKBONE_FETCH_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut was_failing = false;
    loop {
        interval.tick().await;
        let result = fetch_served_backbone_rtts(&client, &regions_url).await;
        was_failing = apply_backbone_fetch_result(result, &override_table, &backbone, was_failing);
    }
}

/// Fetches and parses the coordinator's served backbone RTT pairs from `GET <regions_url>`, applying a
/// [BACKBONE_FETCH_TIMEOUT] request timeout. Returns the served pairs on success; any transport,
/// HTTP-status, or parse failure is surfaced as an error for [apply_backbone_fetch_result] to handle.
async fn fetch_served_backbone_rtts(
    client: &reqwest::Client,
    regions_url: &str,
) -> eyre::Result<Vec<ServedPairRtt>> {
    let resp = client
        .get(regions_url)
        .timeout(BACKBONE_FETCH_TIMEOUT)
        .send()
        .await
        .wrap_err("backbone RTT request to the coordinator failed")?;
    let status = resp.status();
    if !status.is_success() {
        return Err(eyre!("coordinator /regions returned HTTP {status}"));
    }
    let body = resp
        .text()
        .await
        .wrap_err("failed to read the coordinator /regions body")?;
    parse_served_backbone_rtts(&body).wrap_err("failed to parse the coordinator /regions response")
}

/// Applies the outcome of one backbone fetch to the shared table. On success it recomposes the table
/// (served base + operator override) and swaps it in; on failure it keeps the current table. Logs a
/// single line on each transition — an error on working→failing and an info notice on failing→working
/// — so a sustained outage doesn't log every tick. Returns the `was_failing` state for the next call.
fn apply_backbone_fetch_result(
    result: eyre::Result<Vec<ServedPairRtt>>,
    override_table: &BackboneRttTable,
    backbone: &ArcSwap<BackboneRttTable>,
    was_failing: bool,
) -> bool {
    match result {
        Ok(served) => {
            let pair_count = served.len();
            backbone.store(Arc::new(BackboneRttTable::compose(&served, override_table)));
            if was_failing {
                tracing::info!(
                    "backbone RTT fetch recovered; refreshed the served table ({pair_count} pairs)"
                );
            }
            false
        }
        Err(e) => {
            if !was_failing {
                tracing::error!("backbone RTT fetch failed, keeping the current table: {e:?}");
            }
            true
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessTokenResponse {
    process_token: Uuid,
}

async fn get_process_token(State(state): State<MatchmakingApiState>) -> Json<ProcessTokenResponse> {
    Json(ProcessTokenResponse {
        process_token: state.process_token,
    })
}

pub fn create_matchmaking_api(
    db_pool: PgPool,
    redis_pool: RedisPool,
    config: Arc<ArcSwap<MatchmakerConfig>>,
    coordinator_url: Option<String>,
) -> Router<AppState> {
    metrics::describe_metrics();

    // The operator override (`SB_REGION_BACKBONE_RTT_JSON`), read once at startup and overlaid on top
    // of the coordinator-served table on every refresh (see `BackboneRttTable::compose`).
    let backbone_override = BackboneRttTable::from_env();
    // The live, swappable backbone table. Seeded override-only (no served pairs yet); this is also its
    // permanent state when no coordinator is configured. When one is, the fetch loop below refreshes
    // it; the search loop reads it each tick, like `config`.
    let initial_backbone = BackboneRttTable::compose(&[], &backbone_override);
    let backbone = Arc::new(ArcSwap::from_pointee(initial_backbone.clone()));

    let rating_distribution = Arc::new(ArcSwap::from_pointee(RatingDistribution::default()));
    tokio::spawn(run_rating_distribution_refresh_loop(
        db_pool,
        rating_distribution.clone(),
    ));

    let state = MatchmakingApiState {
        matchmaker: Arc::new(Mutex::new(Matchmaker::new(
            config.load_full(),
            initial_backbone,
        ))),
        config,
        backbone: backbone.clone(),
        rating_distribution,
        process_token: Uuid::new_v4(),
    };

    // Spawn the autonomous match-finding loop. It runs for the lifetime of the process, and is
    // supervised so a panic restarts it rather than silently stopping all matchmaking.
    tokio::spawn(supervise_search_loop(state.clone(), redis_pool));

    // When a coordinator URL is configured, keep the backbone table refreshed from its `GET /regions`.
    // Without one (dev loopback) the table stays override-only and no fetch task is spawned.
    if let Some(coordinator_url) = coordinator_url {
        tokio::spawn(run_backbone_fetch_loop(
            coordinator_url,
            backbone_override,
            backbone,
        ));
    }

    Router::new()
        .route("/", post(insert_player))
        .route("/requeue", post(requeue_player))
        .route("/token", get(get_process_token))
        .route("/{id}", delete(cancel))
        .with_state(state)
}

async fn insert_player(
    State(state): State<MatchmakingApiState>,
    Json(payload): Json<QueueRequest>,
) -> Result<StatusCode, MatchmakerError> {
    let modes: Vec<MatchmakingType> = payload.mode_ratings.iter().map(|r| r.mode).collect();
    let player = build_player(
        payload.id,
        payload.mode_ratings,
        payload.region,
        payload.rtt_ms,
        Instant::now(),
        payload.search_id,
    );
    {
        let mut matchmaker = lock_matchmaker(&state.matchmaker);
        matchmaker.insert_player(player)?;
    }
    for mode in modes {
        metrics::record_player_queued(mode);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn requeue_player(
    State(state): State<MatchmakingApiState>,
    Json(payload): Json<RequeueRequest>,
) -> impl IntoResponse {
    let ticket_json = match BASE64_STANDARD.decode(payload.ticket.as_bytes()) {
        Ok(t) => t,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(ApiError {
                    code: RsMatchmakerErrorCode::InvalidTicket,
                    message: "Ticket is malformed",
                }),
            )
                .into_response();
        }
    };
    let ticket: QueueTicket = match serde_json::from_slice(&ticket_json) {
        Ok(t) => t,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(ApiError {
                    code: RsMatchmakerErrorCode::InvalidTicket,
                    message: "Ticket is malformed",
                }),
            )
                .into_response();
        }
    };

    if ticket.process_token != state.process_token {
        return (
            StatusCode::GONE,
            Json(ApiError {
                code: RsMatchmakerErrorCode::StaleTicket,
                message: "Server restarted since ticket was issued",
            }),
        )
            .into_response();
    }

    let modes: Vec<MatchmakingType> = ticket.mode_ratings.iter().map(|r| r.mode).collect();
    let mut matchmaker = lock_matchmaker(&state.matchmaker);
    let queue_time = matchmaker.start() + Duration::from_millis(ticket.queue_time);
    match matchmaker.requeue_player(
        build_player(
            ticket.id,
            ticket.mode_ratings,
            ticket.region,
            ticket.rtt_ms,
            queue_time,
            ticket.search_id,
        ),
        queue_time,
    ) {
        Ok(_) => {
            for mode in modes {
                metrics::record_player_requeued(mode);
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => e.into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelQuery {
    /// The search to remove. When given, the player's entry is only removed if it's from this
    /// search, so a removal that arrives after the player's next search was queued leaves it alone.
    search_id: Option<String>,
}

async fn cancel(
    State(state): State<MatchmakingApiState>,
    Path(id): Path<usize>,
    Query(query): Query<CancelQuery>,
) -> impl IntoResponse {
    let mut matchmaker = lock_matchmaker(&state.matchmaker);
    let removed = match query.search_id {
        Some(search_id) => matchmaker.remove_search(id, &search_id),
        None => matchmaker.remove_player(id),
    };
    if removed.is_some() {
        StatusCode::NO_CONTENT.into_response()
    } else {
        (
            StatusCode::NOT_FOUND,
            Json(ApiError {
                code: RsMatchmakerErrorCode::NotFound,
                message: "Player is not in the queue",
            }),
        )
            .into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        PlayerModeRatingDto, QueueTicket, RecentOpponentDto, apply_backbone_fetch_result,
        apply_rating_distribution_result, build_player, build_ticket, fetch_served_backbone_rtts,
    };
    use crate::matchmaking::backbone::{BackboneRttTable, ServedPairRtt};
    use crate::matchmaking::matchmaker::QueueEntry;
    use crate::matchmaking::{MatchmakingType, rating_distribution::RatingDistribution};
    use arc_swap::ArcSwap;
    use base64::Engine as _;
    use base64::prelude::BASE64_STANDARD;
    use color_eyre::eyre::eyre;
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use uuid::Uuid;

    #[test]
    fn recent_opponents_survive_a_requeue_ticket() {
        let start = Instant::now();
        let queued_at = start + Duration::from_secs(100);
        let mode = MatchmakingType::Match1v1;
        let player = build_player(
            7,
            vec![PlayerModeRatingDto {
                mode,
                rating: 1500.0,
                uncertainty: None,
                race: None,
                alternate: None,
                map_selections: None,
                recent_opponents: vec![
                    RecentOpponentDto {
                        user_id: 3,
                        seconds_ago: 40.0,
                    },
                    RecentOpponentDto {
                        user_id: 4,
                        seconds_ago: f64::NAN,
                    },
                ],
            }],
            None,
            None,
            queued_at,
            String::new(),
        );
        let opponents = &player.recent_opponents[&mode];
        assert_eq!(opponents.len(), 1, "invalid ages are dropped");
        assert_eq!(opponents[0].id, 3);
        assert_eq!(opponents[0].played_at, start + Duration::from_secs(60));

        let entry = QueueEntry {
            queue_time: queued_at,
            modes: mode.into(),
            player,
        };
        let ticket: QueueTicket = serde_json::from_slice(
            &BASE64_STANDARD
                .decode(build_ticket(&entry, &Uuid::nil(), start))
                .unwrap(),
        )
        .unwrap();
        let restored = &ticket.mode_ratings[0].recent_opponents;
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0].user_id, 3);
        assert_eq!(restored[0].seconds_ago, 40.0);
    }

    #[test]
    fn tickets_without_recent_opponents_still_parse() {
        let ticket: QueueTicket = serde_json::from_str(
            r#"{
                "id": 1,
                "modeRatings": [{"mode": "1v1", "rating": 1500, "uncertainty": null}],
                "queueTime": 0,
                "searchId": "search-1",
                "processToken": "00000000-0000-0000-0000-000000000000"
            }"#,
        )
        .unwrap();
        assert!(ticket.mode_ratings[0].recent_opponents.is_empty());
    }

    fn served(a: &str, b: &str, rtt_ms: f32) -> ServedPairRtt {
        ServedPairRtt {
            a: a.to_string(),
            b: b.to_string(),
            rtt_ms,
        }
    }

    #[test]
    fn rating_refresh_failure_retains_snapshot_and_success_replaces_it() {
        let mode = MatchmakingType::Match2v2;
        let snapshot = Arc::new(RatingDistribution::from_ratings(
            (0..20).map(|n| (mode, n as f32)),
        ));
        let distribution = ArcSwap::from(snapshot.clone());
        assert!(apply_rating_distribution_result(
            Err(eyre!("unavailable")),
            &distribution,
            false
        ));
        assert!(Arc::ptr_eq(&distribution.load_full(), &snapshot));
        assert!(!apply_rating_distribution_result(
            Ok(RatingDistribution::from_ratings(
                (0..20).map(|n| (mode, n as f32 + 1000.0)),
            )),
            &distribution,
            true,
        ));
        assert!(!Arc::ptr_eq(&distribution.load_full(), &snapshot));
        assert_eq!(distribution.load().mode_stats(mode).1, Some(1014.0));
    }

    #[test]
    fn requeue_ticket_keeps_the_search_id() {
        let start = Instant::now();
        let player = build_player(
            7,
            vec![PlayerModeRatingDto {
                mode: MatchmakingType::Match1v1,
                rating: 1500.0,
                uncertainty: None,
                race: None,
                alternate: None,
                map_selections: None,
                recent_opponents: vec![],
            }],
            None,
            None,
            start,
            "search-7".to_string(),
        );
        let entry = QueueEntry {
            queue_time: start,
            modes: player.ratings.keys().copied().collect(),
            player,
        };
        let token = Uuid::new_v4();

        let encoded = build_ticket(&entry, &token, start);
        let ticket: QueueTicket =
            serde_json::from_slice(&BASE64_STANDARD.decode(encoded).unwrap()).unwrap();
        let requeued = build_player(
            ticket.id,
            ticket.mode_ratings,
            ticket.region,
            ticket.rtt_ms,
            start,
            ticket.search_id,
        );

        assert_eq!(requeued.search_id, "search-7");
    }

    #[test]
    fn fetch_success_swaps_in_composed_table() {
        // An operator override that wins over a served pair of the same key.
        let override_table = BackboneRttTable::new([("eu-west|us-east".to_string(), 55.0)]);
        let backbone = ArcSwap::from_pointee(BackboneRttTable::compose(&[], &override_table));

        let served_pairs = vec![
            served("us-east", "eu-west", 90.0),
            served("ap-south", "us-east", 200.0),
        ];
        let was_failing =
            apply_backbone_fetch_result(Ok(served_pairs), &override_table, &backbone, false);

        assert!(!was_failing);
        let table = backbone.load();
        // Override wins for the pair it names; the other served pair is applied as-is.
        assert_eq!(table.rtt("us-east", "eu-west"), 55.0);
        assert_eq!(table.rtt("ap-south", "us-east"), 200.0);
    }

    #[test]
    fn fetch_failure_keeps_current_table() {
        let override_table = BackboneRttTable::new([("eu-west|us-east".to_string(), 55.0)]);
        // Seed with a previously-fetched served value so we can prove a failure leaves it intact.
        let seeded =
            BackboneRttTable::compose(&[served("ap-south", "us-east", 200.0)], &override_table);
        let backbone = ArcSwap::from_pointee(seeded);

        let was_failing =
            apply_backbone_fetch_result(Err(eyre!("boom")), &override_table, &backbone, false);

        assert!(was_failing);
        let table = backbone.load();
        assert_eq!(table.rtt("ap-south", "us-east"), 200.0);
        assert_eq!(table.rtt("eu-west", "us-east"), 55.0);
    }

    #[test]
    fn fetch_result_tracks_was_failing_transitions() {
        let override_table = BackboneRttTable::default();
        let backbone = ArcSwap::from_pointee(BackboneRttTable::default());

        // working -> failing, then failing -> failing (stays failing).
        assert!(apply_backbone_fetch_result(
            Err(eyre!("x")),
            &override_table,
            &backbone,
            false
        ));
        assert!(apply_backbone_fetch_result(
            Err(eyre!("y")),
            &override_table,
            &backbone,
            true
        ));
        // failing -> working (recovery), then working -> working.
        assert!(!apply_backbone_fetch_result(
            Ok(vec![]),
            &override_table,
            &backbone,
            true
        ));
        assert!(!apply_backbone_fetch_result(
            Ok(vec![]),
            &override_table,
            &backbone,
            false
        ));
    }

    #[tokio::test]
    async fn fetch_served_backbone_rtts_parses_success() {
        let mut server = mockito::Server::new_async().await;
        let body = serde_json::json!({
            "regions": [],
            "backbone_rtts": [
                {"a": "eu-central", "b": "us-east", "rtt_ms": 87, "measured_at": 1752555555}
            ]
        });
        let route = server
            .mock("GET", "/regions")
            .with_status(200)
            .with_header("content-type", "application/json")
            .with_body(body.to_string())
            .create_async()
            .await;

        let client = reqwest::Client::new();
        let url = format!("{}/regions", server.url());
        let served = fetch_served_backbone_rtts(&client, &url).await.unwrap();

        route.assert_async().await;
        assert_eq!(served.len(), 1);
        assert_eq!(served[0].a, "eu-central");
        assert_eq!(served[0].rtt_ms, 87.0);
    }

    #[tokio::test]
    async fn fetch_served_backbone_rtts_errors_on_http_failure() {
        let mut server = mockito::Server::new_async().await;
        let route = server
            .mock("GET", "/regions")
            .with_status(500)
            .create_async()
            .await;

        let client = reqwest::Client::new();
        let url = format!("{}/regions", server.url());
        let result = fetch_served_backbone_rtts(&client, &url).await;

        route.assert_async().await;
        assert!(result.is_err());
    }
}
