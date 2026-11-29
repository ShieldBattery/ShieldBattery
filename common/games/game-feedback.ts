/**
 * How long after a game ends (its start time plus its length) its players can commend or report
 * each other. The server is what enforces this, with `FEEDBACK_WINDOW` in
 * `server-rs/src/game_commends.rs`. Clients use this copy to skip asking about games that are
 * already past it, so the two must stay equal.
 */
export const GAME_FEEDBACK_WINDOW_MS = 24 * 60 * 60 * 1000
