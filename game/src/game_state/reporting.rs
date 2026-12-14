use std::path::Path;
use std::time::Duration;

use base64::prelude::{BASE64_STANDARD, Engine as _};
use bytes::Bytes;

use crate::app_messages::{
    GameEndCause, GameResults, GameResultsMessage, GameServerAuth, RawGameResultsReport,
    ReplayRejected, SbUserId,
};
use crate::{app_socket, companion, graphics_device, machine_info, netcode_v2};

pub(super) async fn send_game_result(
    results: &GameResults,
    server_auth: Option<&GameServerAuth>,
    ws_send: &app_socket::SendMessages,
) {
    // Send results to the app for its UI/state surface. If the app is closed the send fails; ignore
    // it, since the relay report and replay upload below run regardless.
    let results_message = GameResultsMessage {
        time: results.time_ms,
        results: &results.results,
        network_stalls: &results.network_stalls,
        player_colors: &results.player_colors,
        temp_replay_path: results.replay_path.as_ref().and_then(|p| p.to_str()),
    };
    let _ = app_socket::send_message(ws_send, "/game/result", &results_message).await;

    let Some(server_auth) = server_auth else {
        debug!("Had no result code, skipping sending results and replay");
        return;
    };

    // A tracked game's end-of-game report travels over the rally-point2 relay's reliable control
    // stream: build the report the server validates and hand it to the relay driver.
    // `submit_result_report` delivers it for a relay-backed session and does nothing for a
    // sessionless one, so a sessionless solo game submits no result anywhere. That asymmetry is
    // deliberate: a single-human game has nothing to rank, so the server treats it as
    // results-exempt. The replay upload below runs for every game type; it has no relay analogue
    // and always stays on HTTP.
    let report = RawGameResultsReport {
        version: 3,
        user_id: server_auth.user_id,
        result_code: &server_auth.result_code,
        time: results.time_ms,
        players: &results.raw_players,
        net_players: &results.raw_net_players,
        local_player_lose_type: results.local_player_lose_type,
        end_cause: graphics_device::is_lost().then_some(GameEndCause::GraphicsDeviceLost),
    };
    match serde_json::to_vec(&report) {
        Ok(bytes) => {
            netcode_v2::submit_result_report(bytes);
        }
        Err(err) => error!("Failed to serialize game result report: {err}"),
    }

    if let Some(stats) = crate::rollback_live::game_stats() {
        send_rollback_stats(&stats, server_auth).await;
    }

    if let Some(replay_path) = &results.replay_path {
        send_replay(replay_path, server_auth, ws_send).await;
    }
}

/// The rollback stats with the fields that describe the client, flattened into one JSON object.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RollbackStatsBody<'a> {
    #[serde(flatten)]
    stats: &'a crate::rollback_live::GameStats,
    arch: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    os_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wine_version: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
}

fn target_arch() -> &'static str {
    if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        "x86"
    }
}

/// Sends the server what a game that rolled back did, for its statistics. Best effort: a server
/// that refuses it (an older one without the endpoint, or a game it doesn't know this player in)
/// isn't asked again.
async fn send_rollback_stats(
    stats: &crate::rollback_live::GameStats,
    server_auth: &GameServerAuth,
) {
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Request<'a> {
        user_id: SbUserId,
        result_code: &'a str,
        stats: RollbackStatsBody<'a>,
    }

    let url = server_auth.endpoint_url("rollback-stats");
    // The first read can touch the registry, so it stays off the async threads.
    let system = tokio::task::spawn_blocking(machine_info::system_version)
        .await
        .ok();
    let request = Request {
        user_id: server_auth.user_id,
        result_code: &server_auth.result_code,
        stats: RollbackStatsBody {
            stats,
            arch: target_arch(),
            os_version: system.and_then(|system| system.os_version()),
            wine_version: system.and_then(|system| system.wine_version()),
            summary: companion::session_summary().map(|bytes| BASE64_STANDARD.encode(bytes)),
        },
    };
    for attempt in 1..=3 {
        match crate::http::post_json_ignoring_response(&url, &request, Duration::from_secs(15))
            .await
        {
            Ok(()) => {
                debug!("Rollback stats sent");
                return;
            }
            // Anything but a busy server (429) or a game it hasn't finished loading (409) won't
            // take them on a second try either.
            Err(crate::http::Error::Status(status, _))
                if status.is_client_error()
                    && status != hyper::StatusCode::TOO_MANY_REQUESTS
                    && status != hyper::StatusCode::CONFLICT =>
            {
                warn!("The server refused the rollback stats: HTTP {status}");
                return;
            }
            Err(err) => warn!("Error sending rollback stats (attempt {attempt}): {err}"),
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
    }
}

/// Uploads a replay file to the server.
async fn send_replay(
    replay_path: &Path,
    server_auth: &GameServerAuth,
    ws_send: &app_socket::SendMessages,
) {
    let replay_url = server_auth.endpoint_url("replay");

    // Read the replay file
    let replay_data = match tokio::fs::read(replay_path).await {
        Ok(data) => data,
        Err(err) => {
            error!(
                "Failed to read replay file {}: {}",
                replay_path.display(),
                err
            );
            return;
        }
    };

    let file_name = replay_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("replay.rep")
        .to_string();

    for attempt in 0u8..3 {
        let parts = vec![
            crate::http::Part::Text {
                name: "userId",
                value: server_auth.user_id.0.to_string(),
            },
            crate::http::Part::Text {
                name: "resultCode",
                value: server_auth.result_code.clone(),
            },
            crate::http::Part::File {
                name: "replay",
                file_name: file_name.clone(),
                content_type: "application/octet-stream",
                data: Bytes::from(replay_data.clone()),
            },
        ];

        match crate::http::post_multipart(&replay_url, parts, Duration::from_secs(90)).await {
            Ok(_) => {
                debug!("Replay uploaded successfully");
                // Clean up the temporary replay file
                if let Err(err) = tokio::fs::remove_file(replay_path).await {
                    warn!("Failed to delete temporary replay file: {}", err);
                }
                let _ = app_socket::send_message(ws_send, "/game/replayUploaded", ()).await;
                return;
            }
            Err(crate::http::Error::Status(status, Some(code)))
                if code == "ReplayRejected" || code == "ReplaySeedMissing" =>
            {
                // The server judged the file itself, so sending it again can't change the answer.
                // The file stays for the app's diagnostic report.
                error!("Server rejected the replay: HTTP {status} ({code})");
                let _ = app_socket::send_message(
                    ws_send,
                    "/game/replayRejected",
                    ReplayRejected { code },
                )
                .await;
                return;
            }
            Err(err) => {
                error!("Error uploading replay (attempt {}): {}", attempt + 1, err);
            }
        };
    }

    warn!("Failed to upload replay after 3 attempts, leaving file for potential retry");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rollback_live::GameStats;

    fn body_json(body: RollbackStatsBody<'_>) -> serde_json::Value {
        serde_json::to_value(body).unwrap()
    }

    #[test]
    fn extra_fields_sit_beside_the_stats() {
        let stats = GameStats::default();
        let json = body_json(RollbackStatsBody {
            stats: &stats,
            arch: "x64",
            os_version: Some("10.0.26200.9711".into()),
            wine_version: Some("9.0"),
            summary: Some("AQID".into()),
        });
        let fields = json.as_object().unwrap();
        assert_eq!(fields["ticks"], 0);
        assert_eq!(fields["arch"], "x64");
        assert_eq!(fields["osVersion"], "10.0.26200.9711");
        assert_eq!(fields["wineVersion"], "9.0");
        assert_eq!(fields["summary"], "AQID");
        assert_eq!(fields.len(), 30 + 4);
    }

    #[test]
    fn absent_fields_are_left_out() {
        let stats = GameStats::default();
        let json = body_json(RollbackStatsBody {
            stats: &stats,
            arch: target_arch(),
            os_version: None,
            wine_version: None,
            summary: None,
        });
        let fields = json.as_object().unwrap();
        assert!(fields["arch"] == "x64" || fields["arch"] == "x86");
        assert_eq!(fields.len(), 30 + 1);
    }
}
