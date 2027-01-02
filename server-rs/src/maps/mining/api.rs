//! HTTP routes for getting and sending how the bases of maps mine. The app is the only one to use
//! them, and has both as JSON already.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::rejection::JsonRejection;
use axum::extract::{DefaultBodyLimit, State};
use axum::routing::post;
use axum::{Json, Router};
use color_eyre::eyre::eyre;
use serde::{Deserialize, Serialize};
use tracing::error;

use crate::games::AssignedRace;
use crate::maps::MapHash;
use crate::maps::api::MapApiError;
use crate::maps::mining::{
    BaseClaim, ClaimOutcome, KnownBase, MapPoint, MiningRates, MiningRatesError, RaceMining,
    WantedBase,
};
use crate::maps::user_throttle::UserThrottle;
use crate::state::AppState;
use crate::users::CurrentUser;

/// The most a request can have. What is sent of a base with 12 mineral fields is some 40 KB.
const MAX_BODY_BYTES: usize = 256 * 1024;
/// The most bases one request can ask about.
const MAX_BASES: usize = 256;
/// How long to wait before sending rates again when too many others are.
const BUSY_RETRY_AFTER: Duration = Duration::from_secs(30);

/// Limits how many bases each user can send. A map has some 8 to 20.
pub struct MiningRatesThrottle(UserThrottle);

impl Default for MiningRatesThrottle {
    fn default() -> Self {
        Self(UserThrottle::new(60, Duration::from_secs(60)))
    }
}

pub fn create_mining_rates_api() -> Router<AppState> {
    Router::new()
        .route("/", post(send_mining_rates))
        .route("/lookup", post(look_up_mining_rates))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
}

impl From<MiningRatesError> for MapApiError {
    fn from(e: MiningRatesError) -> Self {
        match e {
            MiningRatesError::OtherResultsVersion => Self::OtherResultsVersion,
            MiningRatesError::MapNotFound => Self::NotFound,
            MiningRatesError::Busy => Self::TooManyRequests {
                retry_after: BUSY_RETRY_AFTER,
            },
            MiningRatesError::Internal(e) => {
                error!("Mining rates request failed: {e:?}");
                Self::Internal
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LookUpRequest {
    map_hash: String,
    results_version: u32,
    bases: Vec<WantedBase>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LookUpResponse {
    /// Whether what is measured of this map file can be sent.
    takes_rates: bool,
    bases: Vec<KnownBase>,
}

fn parse_hash(hash: &str) -> Result<MapHash, MapApiError> {
    MapHash::from_hex(hash).ok_or(MapApiError::BadRequest("Invalid map hash"))
}

fn read_body<T>(body: Result<Json<T>, JsonRejection>) -> Result<T, MapApiError> {
    body.map(|Json(body)| body)
        .map_err(|_| MapApiError::BadRequest("Invalid request body"))
}

/// Gets what is known of a map file's bases, whether or not the server has the file.
async fn look_up_mining_rates(
    State(mining_rates): State<Arc<MiningRates>>,
    body: Result<Json<LookUpRequest>, JsonRejection>,
) -> Result<Json<LookUpResponse>, MapApiError> {
    let LookUpRequest {
        map_hash,
        results_version,
        bases,
    } = read_body(body)?;
    let map_hash = parse_hash(&map_hash)?;
    if bases.len() > MAX_BASES {
        return Err(MapApiError::BadRequest("Too many bases"));
    }
    let takes_rates = mining_rates
        .takes_rates_of(&map_hash)
        .await
        .map_err(MiningRatesError::from)?;
    let bases = mining_rates
        .look_up(bases, results_version)
        .await
        .map_err(MiningRatesError::from)?;
    Ok(Json(LookUpResponse { takes_rates, bases }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendRequest {
    map_hash: String,
    results_version: u32,
    /// Where the town hall of the base goes.
    town_hall: MapPoint,
    races: HashMap<AssignedRace, RaceMining>,
}

#[derive(Debug, Serialize)]
struct SendResponse {
    outcomes: HashMap<AssignedRace, ClaimOutcome>,
}

/// Takes what was measured of one base of a map file, and answers once it's checked.
async fn send_mining_rates(
    State(state): State<AppState>,
    current_user: CurrentUser,
    body: Result<Json<SendRequest>, JsonRejection>,
) -> Result<Json<SendResponse>, MapApiError> {
    let request = read_body(body)?;
    let claim = BaseClaim {
        map_hash: parse_hash(&request.map_hash)?,
        results_version: request.results_version,
        town_hall: request.town_hall,
        races: request.races,
    };
    state
        .mining_rates_throttle
        .0
        .try_acquire(current_user.id)
        .map_err(|retry_after| MapApiError::TooManyRequests { retry_after })?;
    // In a task of its own, so a dropped request doesn't let another check start beside its own
    let outcomes = tokio::spawn(state.mining_rates.clone().submit(current_user.id, claim))
        .await
        .map_err(|e| MiningRatesError::Internal(eyre!("Checking mining rates failed: {e}")))??;
    Ok(Json(SendResponse { outcomes }))
}
