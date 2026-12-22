use std::fs::File;
use std::io::Write;
use std::path::Path;

use async_graphql::{EmptySubscription, MergedObject, Schema, SchemaBuilder};
use tokio::io;

use crate::game_commends::{GameCommendsMutation, GameCommendsQuery};
use crate::game_reports::{GameReportsMutation, GameReportsQuery};
use crate::games::GamesQuery;
use crate::leagues::LeaguesQuery;
use crate::maps::{
    MapCollectionsMutation, MapCollectionsQuery, MapDiscoverQuery, MapFamiliesMutation,
    MapFamiliesQuery, MapFeaturesMutation, MapFeaturesQuery, MapOwnersMutation, MapOwnersQuery,
    MapPublishingMutation, MapPublishingQuery, MapTagsMutation, MapTagsQuery, MapsMutation,
    MapsQuery,
};
use crate::matchmaking::admin::{MatchmakingConfigMutation, MatchmakingConfigQuery};
use crate::matchmaking::history::MatchmakingHistoryQuery;
use crate::news::{NewsMutation, NewsQuery};
use crate::twitch::{TwitchMutation, TwitchQuery};
use crate::users::{UsersMutation, UsersQuery};

pub type SbSchema = Schema<Query, Mutation, EmptySubscription>;
pub type SbSchemaBuilder = SchemaBuilder<Query, Mutation, EmptySubscription>;

#[derive(MergedObject, Default)]
pub struct Query(
    GameCommendsQuery,
    GameReportsQuery,
    GamesQuery,
    LeaguesQuery,
    MapsQuery,
    MapFamiliesQuery,
    MapPublishingQuery,
    MapOwnersQuery,
    MapTagsQuery,
    MapCollectionsQuery,
    MapFeaturesQuery,
    MapDiscoverQuery,
    NewsQuery,
    TwitchQuery,
    UsersQuery,
    MatchmakingConfigQuery,
    MatchmakingHistoryQuery,
);

#[derive(MergedObject, Default)]
pub struct Mutation(
    GameCommendsMutation,
    GameReportsMutation,
    MapsMutation,
    MapFamiliesMutation,
    MapPublishingMutation,
    MapOwnersMutation,
    MapTagsMutation,
    MapCollectionsMutation,
    MapFeaturesMutation,
    NewsMutation,
    TwitchMutation,
    UsersMutation,
    MatchmakingConfigMutation,
);

/// How deeply fields may nest in a query in production.
pub const PRODUCTION_MAX_DEPTH: usize = 10;
/// The most a query may cost in production, which bounds how many resolvers it runs. Each selected
/// field costs 1 unless its resolver says otherwise, including the fields of fragments. Sized with
/// headroom over the client's largest query (the map catalog's Discover page).
pub const PRODUCTION_MAX_COMPLEXITY: usize = 600;

pub fn build_schema() -> SbSchemaBuilder {
    Schema::build(Query::default(), Mutation::default(), EmptySubscription)
}

/// Wrties the GraphQL schema to an SDL file at the given path.
pub fn write_schema<P>(path: P) -> io::Result<()>
where
    P: AsRef<Path>,
{
    let schema = build_schema().finish();
    let mut file = File::create(path)?;
    file.write_all(schema.sdl().as_bytes())
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeSet, HashMap};

    use regex::Regex;

    use super::*;

    /// The client's operations by name, each with the fragments it uses, read from the generated
    /// list of the client's documents.
    fn client_operations() -> Vec<(String, String)> {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../client/gql/gql.ts");
        let source = std::fs::read_to_string(path).unwrap();
        let entry = Regex::new(r#"(?m)^  (?:'(.*)'|"(.*)"):\s+typeof types\.\w+(?:Document|Doc)$"#)
            .unwrap();
        let definition = Regex::new(r"(?m)^\s*(query|mutation|fragment)\s+(\w+)").unwrap();
        let spread = Regex::new(r"\.\.\.\s*(\w+)").unwrap();

        let mut fragments = HashMap::new();
        let mut operations = Vec::new();
        for captures in entry.captures_iter(&source) {
            let escaped = captures.get(1).or(captures.get(2)).unwrap().as_str();
            let text = escaped
                .replace("\\n", "\n")
                .replace("\\'", "'")
                .replace("\\\"", "\"");
            for definition in definition.captures_iter(&text) {
                let name = definition[2].to_string();
                match &definition[1] {
                    "fragment" => {
                        fragments.insert(name, text.clone());
                    }
                    _ => operations.push((name, text.clone())),
                }
            }
        }

        operations
            .into_iter()
            .map(|(name, text)| {
                let mut document = text;
                let mut included = BTreeSet::new();
                loop {
                    let missing: BTreeSet<String> = spread
                        .captures_iter(&document)
                        .map(|c| c[1].to_string())
                        .filter(|f| f != "on" && !included.contains(f))
                        .collect();
                    if missing.is_empty() {
                        break;
                    }
                    for fragment in missing {
                        document.push_str(&fragments[&fragment]);
                        included.insert(fragment);
                    }
                }
                (name, document)
            })
            .collect()
    }

    /// Development servers don't limit queries, so a client query over the limits only fails once
    /// it reaches production.
    #[tokio::test]
    async fn client_queries_are_within_the_production_limits() {
        let operations = client_operations();
        assert!(operations.len() > 100, "found {}", operations.len());

        let schema = build_schema()
            .limit_depth(PRODUCTION_MAX_DEPTH)
            .limit_complexity(PRODUCTION_MAX_COMPLEXITY)
            .finish();
        let mut refused = Vec::new();
        for (name, document) in operations {
            // Resolvers have nothing to run on here, so only errors from before they run count
            for error in schema.execute(document).await.errors {
                if error.path.is_empty() {
                    refused.push(format!("{name}: {}", error.message));
                }
            }
        }
        assert!(refused.is_empty(), "{refused:#?}");
    }
}
