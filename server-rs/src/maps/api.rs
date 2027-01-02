//! HTTP routes for uploading maps, regenerating their images and listing the files of a collection
//! download. Uploads are plain multipart requests rather than GraphQL, since they carry files of up
//! to 100 MB.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::multipart::MultipartError;
use axum::extract::{DefaultBodyLimit, FromRequest, Multipart, Path, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use color_eyre::eyre::eyre;
use serde::Serialize;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tower_http::timeout::TimeoutLayer;
use tracing::error;
use typeshare::typeshare;

use crate::maps::collections::download::list_download_files;
use crate::maps::ingest::MapIngestError;
use crate::maps::mining::api::create_mining_rates_api;
use crate::maps::parse::{MAX_MAP_FILE_BYTES, MapExtension};
use crate::maps::user_throttle::UserThrottle;
use crate::maps::{MapHash, SbMapId};
use crate::state::AppState;
use crate::users::CurrentUser;

/// Uploads, parsing and rendering a 100 MB map included, take far longer than other requests.
const MAP_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
/// Room for the multipart framing and the other form fields around the file.
const MULTIPART_OVERHEAD_BYTES: usize = 64 * 1024;

/// The most bytes of uploads held in memory at once, from reading their bodies until they're
/// stored. Uploads that don't fit wait for their turn. Almost every map is under 1 MB, so this only
/// limits how many of the largest ones are handled at once.
const MAX_UPLOAD_BYTES_IN_MEMORY: usize = 3 * MAX_REQUEST_BYTES;
const MAX_REQUEST_BYTES: usize = MAX_MAP_FILE_BYTES + MULTIPART_OVERHEAD_BYTES;

const UPLOADS_PER_WINDOW: u32 = 20;
const UPLOAD_WINDOW: Duration = Duration::from_secs(60);

pub fn create_maps_api() -> Router<AppState> {
    Router::new()
        .route("/", post(upload_map))
        .route("/{map_id}/regenerate", post(regenerate_map_images))
        .route(
            "/collections/{collection_id}/download-files",
            get(list_download_files),
        )
        .nest("/mining-rates", create_mining_rates_api())
        .layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            MAP_REQUEST_TIMEOUT,
        ))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[typeshare]
pub struct UploadMapResponse {
    pub map_id: SbMapId,
}

/// Error codes match the ones the client already handles for map uploads
/// (`MapServiceErrorCode` and `FilesErrorCode`).
#[derive(Debug)]
pub(crate) enum MapApiError {
    InvalidMapFile,
    NoPlayerSlots,
    FileTooLarge,
    BadRequest(&'static str),
    Forbidden,
    NotFound,
    CollectionNotFound,
    TooManyUploads {
        retry_after: Duration,
    },
    TooManyRequests {
        retry_after: Duration,
    },
    /// Mining rates are of another version of the engine than the server's.
    OtherResultsVersion,
    Internal,
}

#[derive(Serialize)]
struct ApiErrorBody {
    code: &'static str,
    message: &'static str,
    /// How long until the request is worth retrying, for requests refused for coming too quickly.
    #[serde(rename = "retryAfterMs", skip_serializing_if = "Option::is_none")]
    retry_after_ms: Option<u128>,
}

impl IntoResponse for MapApiError {
    fn into_response(self) -> Response {
        let retry_after_ms = match &self {
            Self::TooManyUploads { retry_after } | Self::TooManyRequests { retry_after } => {
                Some(retry_after.as_millis())
            }
            _ => None,
        };
        let (status, code, message) = match self {
            Self::InvalidMapFile => (
                StatusCode::BAD_REQUEST,
                "invalidMapFile",
                "The map file is invalid or couldn't be read",
            ),
            Self::NoPlayerSlots => (
                StatusCode::BAD_REQUEST,
                "noPlayerSlots",
                "The map has no player slots",
            ),
            Self::FileTooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "MaxFileSizeExceeded",
                "The map file is too large",
            ),
            Self::BadRequest(message) => (StatusCode::BAD_REQUEST, "badRequest", message),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden", "Forbidden"),
            Self::NotFound => (StatusCode::NOT_FOUND, "notFound", "Map not found"),
            Self::CollectionNotFound => (StatusCode::NOT_FOUND, "notFound", "Collection not found"),
            Self::TooManyUploads { .. } => (
                StatusCode::TOO_MANY_REQUESTS,
                "tooManyRequests",
                "Too many map uploads, try again later",
            ),
            Self::TooManyRequests { .. } => (
                StatusCode::TOO_MANY_REQUESTS,
                "tooManyRequests",
                "Too many requests, try again later",
            ),
            Self::OtherResultsVersion => (
                StatusCode::CONFLICT,
                "otherResultsVersion",
                "The rates are of another version of the engine",
            ),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "internalServerError",
                "Internal server error",
            ),
        };
        let body = ApiErrorBody {
            code,
            message,
            retry_after_ms,
        };
        (status, Json(body)).into_response()
    }
}

impl From<MapIngestError> for MapApiError {
    fn from(e: MapIngestError) -> Self {
        match e {
            MapIngestError::InvalidMapFile => Self::InvalidMapFile,
            MapIngestError::NoPlayerSlots => Self::NoPlayerSlots,
            MapIngestError::NotFound => Self::NotFound,
            MapIngestError::Internal(e) => {
                error!("Map request failed: {e:?}");
                Self::Internal
            }
        }
    }
}

impl From<MultipartError> for MapApiError {
    fn from(e: MultipartError) -> Self {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            Self::FileTooLarge
        } else {
            Self::BadRequest("Invalid multipart body")
        }
    }
}

/// Limits how many maps each user can upload per minute, and how much memory all uploads take.
pub struct UploadThrottle {
    uploads: UserThrottle,
    /// Has one permit for each byte of uploads that can be in memory.
    memory: Arc<Semaphore>,
}

impl Default for UploadThrottle {
    fn default() -> Self {
        Self {
            uploads: UserThrottle::new(UPLOADS_PER_WINDOW, UPLOAD_WINDOW),
            memory: Arc::new(Semaphore::new(MAX_UPLOAD_BYTES_IN_MEMORY)),
        }
    }
}

/// The most bytes the body of a request with `headers` can have. The body can't be longer than its
/// `Content-Length`, and one without a length is only held to the limit for all uploads.
fn max_body_bytes(headers: &HeaderMap) -> usize {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse().ok())
        .unwrap_or(MAX_REQUEST_BYTES)
        .min(MAX_REQUEST_BYTES)
}

impl UploadThrottle {
    /// Waits until `bytes` more of uploads fit in memory, and reserves them until the returned
    /// permit is dropped.
    async fn reserve_memory(&self, bytes: usize) -> OwnedSemaphorePermit {
        let bytes = u32::try_from(bytes).expect("a request's size fits in a u32");
        self.memory
            .clone()
            .acquire_many_owned(bytes)
            .await
            .expect("upload semaphore is never closed")
    }
}

struct MapUpload {
    extension: MapExtension,
    bytes: Vec<u8>,
    earlier_save: Option<MapHash>,
    add_to_library: bool,
}

/// Reads the fields of an upload: `extension`, `file` and, if the file is a newer save of one that
/// was uploaded before, `earlierSave` with that one's hash in hex. The map is added to the uploader's
/// library unless `addToLibrary` is `false`.
async fn read_upload(mut multipart: Multipart) -> Result<MapUpload, MapApiError> {
    let mut extension = None;
    let mut bytes = None;
    let mut earlier_save = None;
    let mut add_to_library = true;
    while let Some(field) = multipart.next_field().await? {
        match field.name() {
            Some("extension") => {
                let value = field.text().await?;
                extension = Some(
                    MapExtension::parse(value.trim())
                        .ok_or(MapApiError::BadRequest("Unsupported map extension"))?,
                );
            }
            Some("file") => {
                if bytes.is_some() {
                    return Err(MapApiError::BadRequest(
                        "A single map file must be provided",
                    ));
                }
                let data = field.bytes().await?;
                if data.len() > MAX_MAP_FILE_BYTES {
                    return Err(MapApiError::FileTooLarge);
                }
                bytes = Some(Vec::from(data));
            }
            Some("earlierSave") => {
                let value = field.text().await?;
                earlier_save = Some(
                    MapHash::from_hex(value.trim())
                        .ok_or(MapApiError::BadRequest("Invalid hash of the earlier save"))?,
                );
            }
            Some("addToLibrary") => {
                add_to_library = match field.text().await?.trim() {
                    "true" => true,
                    "false" => false,
                    _ => return Err(MapApiError::BadRequest("Invalid addToLibrary")),
                };
            }
            _ => {}
        }
    }
    Ok(MapUpload {
        extension: extension.ok_or(MapApiError::BadRequest("extension must be specified"))?,
        bytes: bytes.ok_or(MapApiError::BadRequest(
            "A single map file must be provided",
        ))?,
        earlier_save,
        add_to_library,
    })
}

async fn upload_map(
    State(state): State<AppState>,
    current_user: CurrentUser,
    request: Request,
) -> Result<Json<UploadMapResponse>, MapApiError> {
    state
        .map_upload_throttle
        .uploads
        .try_acquire(current_user.id)
        .map_err(|retry_after| MapApiError::TooManyUploads { retry_after })?;
    let memory = state
        .map_upload_throttle
        .reserve_memory(max_body_bytes(request.headers()))
        .await;
    let multipart = Multipart::from_request(request, &state)
        .await
        .map_err(|_| MapApiError::BadRequest("Invalid multipart body"))?;
    let upload = read_upload(multipart).await?;
    // In a task of its own, so a request that times out or is dropped partway doesn't give its
    // memory back while the map is still being processed.
    let map_id = tokio::spawn(async move {
        let _memory = memory;
        state
            .map_ingester
            .upload(
                upload.bytes,
                upload.extension,
                upload.earlier_save,
                upload.add_to_library,
                current_user.id,
            )
            .await
    })
    .await
    .map_err(|e| MapIngestError::Internal(eyre!("Storing an upload failed: {e}")))??;
    Ok(Json(UploadMapResponse { map_id }))
}

async fn regenerate_map_images(
    State(state): State<AppState>,
    current_user: CurrentUser,
    Path(map_id): Path<SbMapId>,
) -> Result<StatusCode, MapApiError> {
    if !current_user.permissions.manage_maps {
        return Err(MapApiError::Forbidden);
    }
    state.map_ingester.regenerate_images(map_id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_content_length(value: &'static str) -> HeaderMap {
        HeaderMap::from_iter([(header::CONTENT_LENGTH, value.parse().unwrap())])
    }

    #[test]
    fn a_body_is_at_most_its_content_length() {
        assert_eq!(max_body_bytes(&with_content_length("1234")), 1234);
        assert_eq!(
            max_body_bytes(&with_content_length("99999999999")),
            MAX_REQUEST_BYTES
        );
        assert_eq!(max_body_bytes(&HeaderMap::new()), MAX_REQUEST_BYTES);
    }

    #[tokio::test]
    async fn uploads_wait_until_they_fit_in_memory() {
        let throttle = UploadThrottle::default();
        let first = throttle.reserve_memory(MAX_REQUEST_BYTES).await;
        let _second = throttle.reserve_memory(MAX_REQUEST_BYTES).await;
        let _third = throttle.reserve_memory(MAX_REQUEST_BYTES).await;

        let mut waiting = Box::pin(throttle.reserve_memory(1));
        assert!(
            tokio::time::timeout(Duration::from_millis(10), &mut waiting)
                .await
                .is_err()
        );
        drop(first);
        let _fourth = waiting.await;
    }
}
