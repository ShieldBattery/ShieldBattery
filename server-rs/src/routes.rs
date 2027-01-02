use std::sync::Arc;
use std::time::Duration;

use arc_swap::ArcSwap;
use async_graphql::extensions::Tracing;
use async_graphql::http::ALL_WEBSOCKET_PROTOCOLS;
use async_graphql::parser::types::{ExecutableDocument, OperationType, Selection, SelectionSet};
use async_graphql_axum::{GraphQLProtocol, GraphQLRequest, GraphQLResponse, GraphQLWebSocket};
use axum::body::Body;
use axum::extract::{State, WebSocketUpgrade};
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, HeaderName, Request, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Router, middleware};
use axum_client_ip::{ClientIp, ClientIpSource};
use axum_extra::{TypedHeader, headers::UserAgent};
use axum_prometheus::{EndpointLabel, PrometheusMetricLayerBuilder};
use color_eyre::eyre::{self, Context};
use jsonwebtoken::DecodingKey;
use reqwest::Method;
use secrecy::ExposeSecret;
use sqlx::PgPool;
use tower::ServiceBuilder;
use tower_http::ServiceBuilderExt;
use tower_http::classify::ServerErrorsFailureClass;
use tower_http::compression::CompressionLayer;
use tower_http::compression::predicate::{NotForContentType, Predicate, SizeAbove};
use tower_http::cors::{self, AllowCredentials, AllowOrigin};
use tower_http::request_id::MakeRequestUuid;
use tower_http::sensitive_headers::{
    SetSensitiveRequestHeadersLayer, SetSensitiveResponseHeadersLayer,
};
use tower_http::timeout::TimeoutLayer;
use tower_http::trace::TraceLayer;
use tracing::Span;

use crate::configuration::{Env, Settings};
use crate::email::MailgunClient;
use crate::file_store::file_store_from_config;
use crate::game_commends::GameCommendsModule;
use crate::game_reports::GameReportsModule;
use crate::games::GamesModule;
use crate::graphql::errors::ErrorLoggerExtension;
use crate::graphql::schema_builder::SchemaBuilderModuleExt;
use crate::maps::MapsModule;
use crate::maps::api::{UploadThrottle, create_maps_api};
use crate::maps::ingest::MapIngester;
use crate::maps::mining::MiningRates;
use crate::maps::mining::api::MiningRatesThrottle;
use crate::matchmaking::api::create_matchmaking_api;
use crate::matchmaking::config::load_matchmaker_config;
use crate::news::NewsModule;
use crate::redis::RedisPool;
use crate::schema::{PRODUCTION_MAX_COMPLEXITY, PRODUCTION_MAX_DEPTH, SbSchema, build_schema};
use crate::sessions::{SbSession, jwt_middleware};
use crate::state::AppState;
use crate::twitch::{
    TwitchClient, TwitchModule, create_twitch_api, reconcile_subscriptions_loop,
    refresh_live_streams_loop,
};
use crate::users::names::{NameChecker, create_names_api};
use crate::users::{CurrentUser, CurrentUserRepo, UsersModule};

const DATABASE_POOL_CONNECTIONS: &str = "database_pool_connections";
const DATABASE_POOL_MAX_CONNECTIONS: &str = "database_pool_max_connections";
// Header values can be client-controlled, so omit unusually large values instead of allowing
// tracing to amplify them across every log emitted within the request span.
const MAX_TRACED_HEADER_VALUE_LEN: usize = 512;

async fn health_check() -> impl IntoResponse {
    "OK"
}

fn describe_database_pool_metrics() {
    use ::metrics::Unit;

    ::metrics::describe_gauge!(
        DATABASE_POOL_CONNECTIONS,
        Unit::Count,
        "Open PostgreSQL connections, by state"
    );
    ::metrics::describe_gauge!(
        DATABASE_POOL_MAX_CONNECTIONS,
        Unit::Count,
        "Maximum PostgreSQL connections allowed in this process's pool"
    );
}

fn record_database_pool_metrics(db_pool: &PgPool) {
    // These values can change independently while they are sampled, so cap idle at the observed
    // total rather than briefly emitting a negative in-use count during concurrent pool activity.
    let total = db_pool.size() as usize;
    let idle = db_pool.num_idle().min(total);
    let in_use = total - idle;

    ::metrics::gauge!(DATABASE_POOL_CONNECTIONS, "state" => "total").set(total as f64);
    ::metrics::gauge!(DATABASE_POOL_CONNECTIONS, "state" => "idle").set(idle as f64);
    ::metrics::gauge!(DATABASE_POOL_CONNECTIONS, "state" => "in_use").set(in_use as f64);
    ::metrics::gauge!(DATABASE_POOL_MAX_CONNECTIONS)
        .set(db_pool.options().get_max_connections() as f64);
}

fn record_header_field(span: &Span, field: &'static str, headers: &HeaderMap, name: HeaderName) {
    let all_values = headers.get_all(name);
    let mut values = all_values.iter();
    let Some(first) = values.next().and_then(|value| value.to_str().ok()) else {
        return;
    };
    if first.len() > MAX_TRACED_HEADER_VALUE_LEN {
        return;
    }

    let Some(second) = values.next() else {
        span.record(field, first);
        return;
    };
    let Ok(second) = second.to_str() else {
        return;
    };
    if first.len() + 2 + second.len() > MAX_TRACED_HEADER_VALUE_LEN {
        return;
    }

    let mut joined = String::with_capacity(first.len() + 2 + second.len());
    joined.push_str(first);
    joined.push_str(", ");
    joined.push_str(second);

    for value in values {
        let Ok(value) = value.to_str() else {
            return;
        };
        if joined.len() + 2 + value.len() > MAX_TRACED_HEADER_VALUE_LEN {
            return;
        }
        joined.push_str(", ");
        joined.push_str(value);
    }

    span.record(field, joined.as_str());
}

fn record_request_header_fields(span: &Span, headers: &HeaderMap) {
    record_header_field(span, "http.request.headers.host", headers, header::HOST);
    record_header_field(
        span,
        "http.request.headers.content-type",
        headers,
        header::CONTENT_TYPE,
    );
    record_header_field(
        span,
        "http.request.headers.content-length",
        headers,
        header::CONTENT_LENGTH,
    );
    record_header_field(
        span,
        "http.request.headers.accept-encoding",
        headers,
        header::ACCEPT_ENCODING,
    );
    record_header_field(span, "http.request.headers.origin", headers, header::ORIGIN);
    record_header_field(
        span,
        "http.request.headers.access-control-request-method",
        headers,
        header::ACCESS_CONTROL_REQUEST_METHOD,
    );
    record_header_field(
        span,
        "http.request.headers.access-control-request-headers",
        headers,
        header::ACCESS_CONTROL_REQUEST_HEADERS,
    );
    record_header_field(
        span,
        "http.request.headers.upgrade",
        headers,
        header::UPGRADE,
    );
    record_header_field(
        span,
        "http.request.headers.sec-websocket-protocol",
        headers,
        header::SEC_WEBSOCKET_PROTOCOL,
    );
}

fn record_response_header_fields(span: &Span, headers: &HeaderMap) {
    record_header_field(
        span,
        "http.response.headers.content-type",
        headers,
        header::CONTENT_TYPE,
    );
    record_header_field(
        span,
        "http.response.headers.content-length",
        headers,
        header::CONTENT_LENGTH,
    );
    record_header_field(
        span,
        "http.response.headers.content-encoding",
        headers,
        header::CONTENT_ENCODING,
    );
    record_header_field(
        span,
        "http.response.headers.cache-control",
        headers,
        header::CACHE_CONTROL,
    );
    record_header_field(span, "http.response.headers.vary", headers, header::VARY);
    record_header_field(
        span,
        "http.response.headers.retry-after",
        headers,
        header::RETRY_AFTER,
    );
    record_header_field(
        span,
        "http.response.headers.access-control-allow-origin",
        headers,
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
    );
    record_header_field(
        span,
        "http.response.headers.upgrade",
        headers,
        header::UPGRADE,
    );
    record_header_field(
        span,
        "http.response.headers.sec-websocket-protocol",
        headers,
        header::SEC_WEBSOCKET_PROTOCOL,
    );
}

fn make_request_span<B>(request: &Request<B>) -> Span {
    let span = tracing::info_span!(
        "request",
        req.method = %request.method(),
        req.url = %request.uri(),
        req.id = tracing::field::Empty,
        req.userAgent = tracing::field::Empty,
        req.ip = tracing::field::Empty,
        "http.request.headers.host" = tracing::field::Empty,
        "http.request.headers.content-type" = tracing::field::Empty,
        "http.request.headers.content-length" = tracing::field::Empty,
        "http.request.headers.accept-encoding" = tracing::field::Empty,
        "http.request.headers.origin" = tracing::field::Empty,
        "http.request.headers.access-control-request-method" = tracing::field::Empty,
        "http.request.headers.access-control-request-headers" = tracing::field::Empty,
        "http.request.headers.upgrade" = tracing::field::Empty,
        "http.request.headers.sec-websocket-protocol" = tracing::field::Empty,
        res.statusCode = tracing::field::Empty,
        res.responseTime = tracing::field::Empty,
        "http.response.headers.content-type" = tracing::field::Empty,
        "http.response.headers.content-length" = tracing::field::Empty,
        "http.response.headers.content-encoding" = tracing::field::Empty,
        "http.response.headers.cache-control" = tracing::field::Empty,
        "http.response.headers.vary" = tracing::field::Empty,
        "http.response.headers.retry-after" = tracing::field::Empty,
        "http.response.headers.access-control-allow-origin" = tracing::field::Empty,
        "http.response.headers.upgrade" = tracing::field::Empty,
        "http.response.headers.sec-websocket-protocol" = tracing::field::Empty,
        error = tracing::field::Empty,
        errorMessage = tracing::field::Empty,
    );

    record_header_field(
        &span,
        "req.id",
        request.headers(),
        HeaderName::from_static("x-request-id"),
    );
    record_header_field(
        &span,
        "req.userAgent",
        request.headers(),
        header::USER_AGENT,
    );
    // TODO(tec27): Ideally this would come from our IP source, but extracting it is async and we
    // can't easily make use of that here, so it'll take some more figuring out to make work
    record_header_field(
        &span,
        "req.ip",
        request.headers(),
        HeaderName::from_static("x-real-ip"),
    );
    record_request_header_fields(&span, request.headers());

    span
}

fn record_response_fields<B>(response: &Response<B>, latency: Duration, span: &Span) {
    span.record("res.statusCode", response.status().as_u16());
    span.record("res.responseTime", latency.as_millis());
    record_response_header_fields(span, response.headers());
}

/// A response extension marking the answer to a request that arrives constantly and looks the same
/// every time, so that a log line for each one that succeeds says nothing. A marked response is
/// logged only when it reports an error. Metrics still count every request.
#[derive(Clone, Copy)]
struct RoutineRequest;

/// Returns whether a completed request is left out of the log.
fn is_unlogged_response<B>(response: &Response<B>) -> bool {
    let status = response.status();
    response.extensions().get::<RoutineRequest>().is_some()
        && !status.is_client_error()
        && !status.is_server_error()
}

/// Marks every response that passes through as routine.
async fn mark_routine(mut response: Response) -> Response {
    response.extensions_mut().insert(RoutineRequest);
    response
}

/// Marks the answers to CORS preflights as routine: browsers send one ahead of most requests, and
/// each is immediately followed by the request it asked about. Must be layered outside of the CORS
/// layer, which answers preflights itself without calling anything inside of it.
async fn mark_cors_preflights(request: Request<Body>, next: Next) -> Response {
    let is_preflight = request.method() == Method::OPTIONS
        && request
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut response = next.run(request).await;
    if is_preflight {
        response.extensions_mut().insert(RoutineRequest);
    }
    response
}

/// The root query fields that read a public feed: who and what is live, what has been announced,
/// and which leagues are running or coming up. Every open client loads or polls these, and they
/// read the same for everyone.
const PUBLIC_FEED_QUERY_FIELDS: &[&str] = &[
    "activeLeagues",
    "futureLeagues",
    "liveGames",
    "liveStreamUserIds",
    "liveStreams",
    "newsPosts",
    "urgentMessage",
];

/// How many fragments deep a query's root selections are followed. A document reaches this check
/// before it has been validated, so one of its fragments may spread itself.
const MAX_ROOT_FRAGMENT_DEPTH: usize = 4;

/// Returns whether a GraphQL request does nothing but read public feeds. This looks at what the
/// document selects rather than its operation name, since the name is whatever the sender chooses
/// to call it.
fn is_public_feed_query(request: &mut async_graphql::Request) -> bool {
    let Ok(document) = request.parsed_query() else {
        return false;
    };
    let mut operations = document.operations.iter();
    let (Some((_, operation)), None) = (operations.next(), operations.next()) else {
        return false;
    };
    operation.node.ty == OperationType::Query
        && selects_only_public_feeds(
            &operation.node.selection_set.node,
            document,
            MAX_ROOT_FRAGMENT_DEPTH,
        )
}

/// Returns whether every field a root selection set selects, directly or through fragments, is a
/// public feed. `depth` is how many more fragments may be followed.
fn selects_only_public_feeds(
    selection_set: &SelectionSet,
    document: &ExecutableDocument,
    depth: usize,
) -> bool {
    selection_set
        .items
        .iter()
        .all(|selection| match &selection.node {
            Selection::Field(field) => {
                let name = field.node.name.node.as_str();
                name == "__typename" || PUBLIC_FEED_QUERY_FIELDS.contains(&name)
            }
            Selection::FragmentSpread(spread) => {
                depth > 0
                    && document
                        .fragments
                        .get(&spread.node.fragment_name.node)
                        .is_some_and(|fragment| {
                            selects_only_public_feeds(
                                &fragment.node.selection_set.node,
                                document,
                                depth - 1,
                            )
                        })
            }
            Selection::InlineFragment(fragment) => {
                depth > 0
                    && selects_only_public_feeds(
                        &fragment.node.selection_set.node,
                        document,
                        depth - 1,
                    )
            }
        })
}

fn cors_layer() -> cors::CorsLayer {
    cors::CorsLayer::new()
        // NOTE(tec27): We do this instead of `Any` because browsers will preflight every request
        // with an Authorization header for `*`, but not if we specify that this specific origin is
        // allowed
        .allow_origin(AllowOrigin::predicate(|_, _| true))
        .allow_headers([CONTENT_TYPE, header::AUTHORIZATION])
        .allow_methods([
            Method::DELETE,
            Method::GET,
            Method::HEAD,
            Method::PATCH,
            Method::POST,
            Method::PUT,
        ])
        .allow_credentials(AllowCredentials::yes())
        .max_age(Duration::from_secs(60 * 60 * 24))
}

async fn graphql_handler(
    ip: ClientIp,
    user_agent: Option<TypedHeader<UserAgent>>,
    session: SbSession,
    current_user: Option<CurrentUser>,
    State(schema): State<SbSchema>,
    req: GraphQLRequest,
) -> Response {
    let mut request = req.into_inner();
    let is_routine = is_public_feed_query(&mut request);
    let result = schema
        .execute(
            request
                .data(ip)
                .data(user_agent)
                .data(session)
                .data(current_user),
        )
        .await;

    let is_routine = is_routine && result.is_ok();
    let mut response = GraphQLResponse::from(result).into_response();
    if is_routine {
        response.extensions_mut().insert(RoutineRequest);
    }
    response
}

async fn graphql_ws_handler(
    State(schema): State<SbSchema>,
    protocol: GraphQLProtocol,
    websocket: WebSocketUpgrade,
) -> Response {
    websocket
        .protocols(ALL_WEBSOCKET_PROTOCOLS)
        .on_upgrade(move |stream| {
            // TODO(tec27): Implement on_connection_init that grabs the session (might be passed
            // over the websocket rather than grabbed from headers? unsure)
            GraphQLWebSocket::new(stream, schema.clone(), protocol).serve()
        })
}

async fn only_unforwarded_clients(request: Request<Body>, next: Next) -> Response {
    if request
        .headers()
        .get(HeaderName::from_static("x-real-ip"))
        .is_some()
    {
        (StatusCode::NOT_FOUND, "Not Found").into_response()
    } else {
        next.run(request).await
    }
}

pub async fn create_app(
    db_pool: PgPool,
    redis_pool: RedisPool,
    settings: Settings,
) -> eyre::Result<Router> {
    let mailgun = Arc::new(MailgunClient::new(
        settings.mailgun.clone(),
        settings.canonical_host.clone(),
    ));
    let file_store = file_store_from_config(&settings)
        .await
        .wrap_err("Creating file store failed")?;

    let ip_source = if settings.reverse_proxied {
        ClientIpSource::XRealIp
    } else {
        ClientIpSource::ConnectInfo
    };

    let name_checker = NameChecker::new(db_pool.clone());

    // Load the runtime matchmaker config from the DB into a swappable handle shared by the search
    // loop (reads it each tick) and the admin GraphQL mutation (rewrites + hot-reloads it). Falls
    // back to built-in defaults if the row is missing/unparseable.
    let matchmaker_config = Arc::new(ArcSwap::from_pointee(
        load_matchmaker_config(&db_pool).await,
    ));

    // Only present when Twitch is configured; disables the integration otherwise.
    let twitch_client = TwitchClient::from_settings(&settings);
    if let Some(twitch_client) = twitch_client.clone() {
        tokio::spawn(reconcile_subscriptions_loop(
            twitch_client.clone(),
            db_pool.clone(),
        ));
        tokio::spawn(refresh_live_streams_loop(
            twitch_client,
            db_pool.clone(),
            redis_pool.clone(),
        ));
    }

    let map_ingester = Arc::new(MapIngester::new(
        db_pool.clone(),
        file_store.clone(),
        &settings,
    ));
    tokio::spawn(map_ingester.clone().maintenance_loop());
    let mining_rates = Arc::new(MiningRates::new(db_pool.clone(), file_store.clone()));

    crate::graphql::errors::describe_metrics();
    crate::redis::describe_metrics();

    let schema = build_schema()
        .extension(Tracing)
        .extension(ErrorLoggerExtension)
        .data(settings.clone())
        .data(db_pool.clone())
        .data(redis_pool.clone())
        .data(mailgun.clone())
        .data(file_store.clone())
        .data(name_checker.clone())
        .data(matchmaker_config.clone())
        .data(twitch_client.clone())
        .module(TwitchModule::new(db_pool.clone(), redis_pool.clone()))
        .module(MapsModule::new(db_pool.clone()))
        .module(GamesModule::new(db_pool.clone()))
        .module(GameCommendsModule::new(db_pool.clone()))
        .module(GameReportsModule::new(db_pool.clone()))
        .module(NewsModule::new(db_pool.clone()))
        .module(UsersModule::new(
            db_pool.clone(),
            redis_pool.clone(),
            file_store.clone(),
        ))
        .limit_depth(if settings.env == Env::Production {
            // TODO(tec27): Figure out good limits
            PRODUCTION_MAX_DEPTH
        } else {
            // NOTE(tec27): GQLi introspection is a pretty deep query so we allow much greater in
            // dev mode
            999999
        })
        .limit_complexity(if settings.env == Env::Production {
            PRODUCTION_MAX_COMPLEXITY
        } else {
            // NOTE(tec27): GQLi introspection selects a very large number of fields, so we allow
            // much greater in dev mode
            999999
        })
        .finish();

    let sensitive_headers: Arc<[_]> = Arc::new([
        header::AUTHORIZATION,
        header::PROXY_AUTHORIZATION,
        header::COOKIE,
        header::SET_COOKIE,
        HeaderName::from_static("sb-session-id"),
    ]);

    // Unmatched requests (mostly internet vulnerability scanners probing this public host) must
    // not put their raw path in the `endpoint` label: every unique probe path would mint a new
    // set of counter+histogram series, growing Prometheus cardinality without bound. Collapse
    // them all into one label value; matched routes keep their route template.
    let (prometheus_layer, metric_handle) = PrometheusMetricLayerBuilder::new()
        .with_endpoint_label_type(EndpointLabel::MatchedPathWithFallbackFn(|_| {
            String::from("<unmatched>")
        }))
        .with_default_metrics()
        .build_pair();
    describe_database_pool_metrics();

    let metrics_db_pool = db_pool.clone();
    let metrics_router = Router::new()
        .route(
            "/",
            get(move || {
                let metric_handle = metric_handle.clone();
                let db_pool = metrics_db_pool.clone();
                async move {
                    record_database_pool_metrics(&db_pool);
                    metric_handle.render()
                }
            }),
        )
        .layer(middleware::from_fn(only_unforwarded_clients));
    let names_router = create_names_api().layer(middleware::from_fn(only_unforwarded_clients));
    let matchmaker_router = create_matchmaking_api(
        db_pool.clone(),
        redis_pool.clone(),
        matchmaker_config,
        settings.rp2_coordinator_url.clone(),
    )
    // Every call here comes from the Node server, nearly always on behalf of a client request
    // that it logs itself.
    .layer(middleware::map_response(mark_routine))
    .layer(middleware::from_fn(only_unforwarded_clients));

    let app_state = AppState {
        settings: Arc::new(settings.clone()),
        current_user_repo: CurrentUserRepo::new(
            db_pool.clone(),
            redis_pool.clone(),
            file_store.clone(),
        ),
        name_checker,
        db_pool,
        redis_pool,
        mailgun,
        file_store,
        jwt_key: Arc::new(DecodingKey::from_secret(
            settings.jwt_secret.expose_secret().as_ref(),
        )),
        graphql_schema: schema.clone(),
        twitch_client,
        map_ingester,
        map_upload_throttle: Arc::new(UploadThrottle::default()),
        mining_rates,
        mining_rates_throttle: Arc::new(MiningRatesThrottle::default()),
    };

    Ok(Router::new()
        .route("/healthcheck", get(health_check))
        .route("/gql", get(graphql_handler).post(graphql_handler))
        .route("/gql/ws", get(graphql_ws_handler))
        // Twitch EventSub webhook -- external-facing (Twitch calls it) and unauthenticated (verified
        // by HMAC signature instead), so it stays on the main router rather than behind
        // `only_unforwarded_clients`.
        .nest("/twitch", create_twitch_api())
        .nest("/users/names", names_router)
        .nest("/matchmaker", matchmaker_router)
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            Duration::from_secs(15),
        ))
        // Map uploads need a longer timeout and a larger body limit, so they sit outside the
        // default timeout and set their own.
        .nest("/maps", create_maps_api())
        .layer(
            ServiceBuilder::new()
                .layer(prometheus_layer)
                .layer(SetSensitiveRequestHeadersLayer::from_shared(Arc::clone(
                    &sensitive_headers,
                )))
                .set_x_request_id(MakeRequestUuid)
                .layer(ip_source.into_extension())
                .layer(
                    TraceLayer::new_for_http()
                        .make_span_with(make_request_span)
                        .on_response(|response: &Response<_>, latency: Duration, span: &Span| {
                            record_response_fields(response, latency, span);

                            if !is_unlogged_response(response) {
                                tracing::info!("request completed");
                            }
                        })
                        .on_failure(
                            |error: ServerErrorsFailureClass, latency: Duration, span: &Span| {
                                span.record("errorMessage", error.to_string());
                                span.record("res.responseTime", latency.as_millis());
                                tracing::error!(error = error.to_string(), "request failed");
                            },
                        ),
                )
                .layer(
                    CompressionLayer::new().no_br().compress_when(
                        SizeAbove::new(1024)
                            .and(NotForContentType::GRPC)
                            .and(NotForContentType::IMAGES)
                            .and(NotForContentType::SSE),
                    ),
                )
                .layer(middleware::from_fn(mark_cors_preflights))
                .layer(cors_layer())
                .layer(middleware::from_fn_with_state(
                    app_state.clone(),
                    jwt_middleware,
                ))
                .layer(SetSensitiveResponseHeadersLayer::from_shared(
                    sensitive_headers,
                ))
                .propagate_x_request_id()
                .into_inner(),
        )
        .with_state(app_state)
        .nest("/metrics", metrics_router))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use axum::http::HeaderValue;
    use serde_json::{Value, json};
    use tower::ServiceExt;
    use tracing::{Event, Subscriber};
    use tracing_bunyan_formatter::{JsonStorage, JsonStorageLayer};
    use tracing_subscriber::Layer;
    use tracing_subscriber::layer::{Context as LayerContext, SubscriberExt};
    use tracing_subscriber::registry::LookupSpan;

    use super::*;

    #[derive(Clone)]
    struct CaptureSpanFields {
        fields: Arc<Mutex<Option<HashMap<String, Value>>>>,
    }

    impl<S> Layer<S> for CaptureSpanFields
    where
        S: Subscriber + for<'a> LookupSpan<'a>,
    {
        fn on_event(&self, event: &Event<'_>, ctx: LayerContext<'_, S>) {
            let Some(span) = ctx.event_span(event) else {
                return;
            };
            let extensions = span.extensions();
            let Some(storage) = extensions.get::<JsonStorage>() else {
                return;
            };
            let fields = storage
                .values()
                .iter()
                .map(|(&key, value)| (key.to_string(), value.clone()))
                .collect();
            *self.fields.lock().unwrap() = Some(fields);
        }
    }

    fn capture_request_fields(
        request: &Request<Body>,
        response: &Response<Body>,
    ) -> HashMap<String, Value> {
        let captured = Arc::new(Mutex::new(None));
        let subscriber =
            tracing_subscriber::registry()
                .with(JsonStorageLayer)
                .with(CaptureSpanFields {
                    fields: Arc::clone(&captured),
                });

        tracing::subscriber::with_default(subscriber, || {
            let span = make_request_span(request);
            record_response_fields(response, Duration::from_millis(25), &span);
            span.in_scope(|| tracing::info!("request completed"));
        });

        captured
            .lock()
            .unwrap()
            .take()
            .expect("request event should have been captured")
    }

    fn assert_field(fields: &HashMap<String, Value>, name: &str, expected: &str) {
        assert_eq!(fields.get(name), Some(&json!(expected)), "{name}");
    }

    #[test]
    fn allowlisted_headers_are_recorded_as_structured_fields() {
        let request = Request::builder()
            .method("POST")
            .uri("/gql")
            .header("x-request-id", "request-123")
            .header(header::USER_AGENT, "ShieldBattery/Test")
            .header("x-real-ip", "192.0.2.10")
            .header(header::HOST, "api.example.test")
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONTENT_LENGTH, "128")
            .header(header::ACCEPT_ENCODING, "gzip, zstd")
            .header(header::ORIGIN, "https://example.test")
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .header(
                header::ACCESS_CONTROL_REQUEST_HEADERS,
                "authorization, content-type",
            )
            .header(header::UPGRADE, "websocket")
            .header(
                header::SEC_WEBSOCKET_PROTOCOL,
                "graphql-transport-ws, graphql-ws",
            )
            .body(Body::empty())
            .unwrap();
        let response = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONTENT_LENGTH, "64")
            .header(header::CONTENT_ENCODING, "zstd")
            .header(header::CACHE_CONTROL, "private, max-age=0")
            .header(header::VARY, "origin")
            .header(header::VARY, "accept-encoding")
            .header(header::RETRY_AFTER, "30")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "https://example.test")
            .header(header::UPGRADE, "websocket")
            .header(header::SEC_WEBSOCKET_PROTOCOL, "graphql-transport-ws")
            .body(Body::empty())
            .unwrap();

        let fields = capture_request_fields(&request, &response);

        assert_field(&fields, "req.id", "request-123");
        assert_field(&fields, "req.userAgent", "ShieldBattery/Test");
        assert_field(&fields, "req.ip", "192.0.2.10");
        assert_field(&fields, "http.request.headers.host", "api.example.test");
        assert_field(
            &fields,
            "http.request.headers.content-type",
            "application/json",
        );
        assert_field(&fields, "http.request.headers.content-length", "128");
        assert_field(
            &fields,
            "http.request.headers.accept-encoding",
            "gzip, zstd",
        );
        assert_field(
            &fields,
            "http.request.headers.origin",
            "https://example.test",
        );
        assert_field(
            &fields,
            "http.request.headers.access-control-request-method",
            "POST",
        );
        assert_field(
            &fields,
            "http.request.headers.access-control-request-headers",
            "authorization, content-type",
        );
        assert_field(&fields, "http.request.headers.upgrade", "websocket");
        assert_field(
            &fields,
            "http.request.headers.sec-websocket-protocol",
            "graphql-transport-ws, graphql-ws",
        );
        assert_field(
            &fields,
            "http.response.headers.content-type",
            "application/json",
        );
        assert_field(&fields, "http.response.headers.content-length", "64");
        assert_field(&fields, "http.response.headers.content-encoding", "zstd");
        assert_field(
            &fields,
            "http.response.headers.cache-control",
            "private, max-age=0",
        );
        assert_field(
            &fields,
            "http.response.headers.vary",
            "origin, accept-encoding",
        );
        assert_field(&fields, "http.response.headers.retry-after", "30");
        assert_field(
            &fields,
            "http.response.headers.access-control-allow-origin",
            "https://example.test",
        );
        assert_field(&fields, "http.response.headers.upgrade", "websocket");
        assert_field(
            &fields,
            "http.response.headers.sec-websocket-protocol",
            "graphql-transport-ws",
        );
    }

    #[test]
    fn sensitive_and_unapproved_headers_are_not_recorded() {
        let request = Request::builder()
            .uri("/healthcheck")
            .header(header::CONTENT_TYPE, "request-allowed")
            .header(header::AUTHORIZATION, "request-authorization-secret")
            .header(
                header::PROXY_AUTHORIZATION,
                "request-proxy-authorization-secret",
            )
            .header(header::COOKIE, "request-cookie-secret")
            .header("sb-session-id", "request-session-secret")
            .header(
                "twitch-eventsub-message-signature",
                "request-twitch-signature-secret",
            )
            .header(header::REFERER, "request-referer-secret")
            .header("x-custom-secret", "request-custom-secret")
            .body(Body::empty())
            .unwrap();
        let response = Response::builder()
            .header(header::CONTENT_TYPE, "response-allowed")
            .header(header::SET_COOKIE, "response-cookie-secret")
            .header(header::LOCATION, "response-location-secret")
            .header("x-custom-secret", "response-custom-secret")
            .body(Body::empty())
            .unwrap();

        let fields = capture_request_fields(&request, &response);

        assert_field(
            &fields,
            "http.request.headers.content-type",
            "request-allowed",
        );
        assert_field(
            &fields,
            "http.response.headers.content-type",
            "response-allowed",
        );
        assert!(!fields.contains_key("req.headers"));
        assert!(!fields.contains_key("res.headers"));

        let serialized = serde_json::to_string(&fields).unwrap();
        for secret in [
            "request-authorization-secret",
            "request-proxy-authorization-secret",
            "request-cookie-secret",
            "request-session-secret",
            "request-twitch-signature-secret",
            "request-referer-secret",
            "request-custom-secret",
            "response-cookie-secret",
            "response-location-secret",
            "response-custom-secret",
        ] {
            assert!(!serialized.contains(secret), "{secret} was recorded");
        }
    }

    #[test]
    fn invalid_or_oversized_header_values_are_not_recorded() {
        let mut request = Request::builder()
            .uri("/healthcheck")
            .body(Body::empty())
            .unwrap();
        request.headers_mut().insert(
            header::ORIGIN,
            HeaderValue::from_str(&"a".repeat(MAX_TRACED_HEADER_VALUE_LEN + 1)).unwrap(),
        );
        request.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_bytes(&[0xff]).unwrap(),
        );
        let response = Response::new(Body::empty());

        let fields = capture_request_fields(&request, &response);

        assert!(!fields.contains_key("http.request.headers.origin"));
        assert!(!fields.contains_key("http.request.headers.content-type"));
    }

    fn is_public_feed(query: &str) -> bool {
        is_public_feed_query(&mut async_graphql::Request::new(query))
    }

    #[test]
    fn public_feed_queries_are_recognized_by_what_they_select() {
        for query in [
            "query LiveUserIds {
  liveStreamUserIds
}",
            "{ ids: liveStreamUserIds }",
            "query ChannelActivity {
                liveStreams { id user { id name __typename } ...Entry __typename }
                liveGames { id startTime __typename }
            }
            fragment Entry on LiveStream { id title __typename }",
            "query GamesPageContent { ...Feed }
            fragment Feed on Query { liveGames { id __typename } __typename }",
            "query HomePageContent {
                urgentMessage { id title __typename }
                ...Leagues
                ...News
            }
            fragment Leagues on Query {
                activeLeagues { id __typename }
                futureLeagues { id __typename }
                __typename
            }
            fragment News on Query { newsPosts(first: 10) { edges { node { id } } } __typename }",
            "{ ... on Query { liveGames { id } ...Streams } }
            fragment Streams on Query { liveStreams { id } }",
        ] {
            assert!(is_public_feed(query), "{query}");
        }
    }

    #[test]
    fn other_documents_are_not_public_feed_queries() {
        for query in [
            // Borrowing the operation name or aliasing to a feed's name changes nothing.
            "query LiveUserIds { currentUser { id } }",
            "query LiveUserIds { liveStreamUserIds: currentUser { id } }",
            "query LiveUserIds { liveStreamUserIds currentUser { id } }",
            // Neither does reaching another field through a fragment.
            "query Feed { liveGames { id } ...Fields } fragment Fields on Query { currentUser { id } }",
            "query Feed { ... on Query { liveGames { id } user(id: 1) { id } } }",
            "query Feed { ...A } fragment A on Query { liveGames { id } ...B }
            fragment B on Query { currentUser { id } }",
            "query Feed { ...Missing }",
            "query Feed { liveGames { id } ...Loop } fragment Loop on Query { liveGames { id } ...Loop }",
            "query LiveUserIds { liveStreamUserIds } query Other { currentUser { id } }",
            "mutation LiveUserIds { liveStreamUserIds }",
            "query LiveUserIds {",
            "",
        ] {
            assert!(!is_public_feed(query), "{query}");
        }
    }

    #[test]
    fn fragments_nested_too_deeply_are_not_followed() {
        let nested = |levels: usize| {
            let mut query = String::from("{ ...F0 }");
            for level in 0..levels {
                query.push_str(&format!(
                    " fragment F{level} on Query {{ ...F{} }}",
                    level + 1
                ));
            }
            query.push_str(&format!(
                " fragment F{levels} on Query {{ liveGames {{ id }} }}"
            ));
            query
        };

        assert!(is_public_feed(&nested(MAX_ROOT_FRAGMENT_DEPTH - 1)));
        assert!(!is_public_feed(&nested(MAX_ROOT_FRAGMENT_DEPTH)));
    }

    /// Builds a router with the layers that mark routine requests, inside of the others that
    /// rebuild responses on their way out to the logging layer.
    fn routine_marking_app() -> Router {
        Router::new()
            .route("/plain", get(|| async { "plain" }))
            .route(
                "/routine",
                get(|| async { "routine" }).layer(middleware::map_response(mark_routine)),
            )
            .route(
                "/routine-failure",
                get(|| async { StatusCode::NOT_FOUND })
                    .layer(middleware::map_response(mark_routine)),
            )
            .layer(
                ServiceBuilder::new()
                    .layer(TimeoutLayer::with_status_code(
                        StatusCode::REQUEST_TIMEOUT,
                        Duration::from_secs(15),
                    ))
                    .layer(CompressionLayer::new())
                    .layer(middleware::from_fn(mark_cors_preflights))
                    .layer(cors_layer()),
            )
    }

    async fn is_unlogged(request: Request<Body>) -> bool {
        let response = routine_marking_app().oneshot(request).await.unwrap();
        is_unlogged_response(&response)
    }

    fn request_to(method: Method, uri: &str) -> axum::http::request::Builder {
        Request::builder()
            .method(method)
            .uri(uri)
            .header(header::ORIGIN, "https://example.test")
            .header(header::ACCEPT_ENCODING, "gzip")
    }

    #[tokio::test]
    async fn ordinary_requests_are_logged() {
        let request = request_to(Method::GET, "/plain")
            .body(Body::empty())
            .unwrap();
        assert!(!is_unlogged(request).await);
    }

    #[tokio::test]
    async fn cors_preflights_are_not_logged() {
        let request = request_to(Method::OPTIONS, "/plain")
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "POST")
            .body(Body::empty())
            .unwrap();
        assert!(is_unlogged(request).await);
    }

    #[tokio::test]
    async fn options_requests_that_are_not_preflights_are_logged() {
        let request = request_to(Method::OPTIONS, "/plain")
            .body(Body::empty())
            .unwrap();
        assert!(!is_unlogged(request).await);
    }

    #[tokio::test]
    async fn routine_requests_are_logged_only_when_they_fail() {
        let request = request_to(Method::GET, "/routine")
            .body(Body::empty())
            .unwrap();
        assert!(is_unlogged(request).await);

        let request = request_to(Method::GET, "/routine-failure")
            .body(Body::empty())
            .unwrap();
        assert!(!is_unlogged(request).await);
    }
}
