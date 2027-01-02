use crate::configuration::Settings;
use crate::email::MailgunClient;
use crate::file_store::FileStore;
use crate::maps::api::UploadThrottle;
use crate::maps::ingest::MapIngester;
use crate::maps::mining::MiningRates;
use crate::maps::mining::api::MiningRatesThrottle;
use crate::redis::RedisPool;
use crate::schema::SbSchema;
use crate::twitch::TwitchClient;
use crate::users::CurrentUserRepo;
use crate::users::names::NameChecker;
use axum::extract::FromRef;
use jsonwebtoken::DecodingKey;
use sqlx::PgPool;
use std::sync::Arc;

#[derive(Clone, FromRef)]
pub struct AppState {
    pub settings: Arc<Settings>,
    pub db_pool: PgPool,
    pub redis_pool: RedisPool,
    pub mailgun: Arc<MailgunClient>,
    pub file_store: FileStore,
    pub jwt_key: Arc<DecodingKey>,
    pub graphql_schema: SbSchema,
    pub current_user_repo: CurrentUserRepo,
    pub name_checker: NameChecker,
    /// `None` when Twitch isn't configured.
    pub twitch_client: Option<Arc<TwitchClient>>,
    pub map_ingester: Arc<MapIngester>,
    pub map_upload_throttle: Arc<UploadThrottle>,
    pub mining_rates: Arc<MiningRates>,
    pub mining_rates_throttle: Arc<MiningRatesThrottle>,
}
