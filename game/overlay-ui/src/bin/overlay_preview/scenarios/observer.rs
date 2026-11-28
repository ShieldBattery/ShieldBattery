//! The observer scenario, with a fake game behind it.
//!
//! The observer panels report on a game rather than acting on one, so a scenario of frozen numbers
//! would prove almost nothing: a bank that never moves cannot show whether a number jitters its
//! column wider, and a production row that never fills cannot show whether a progress bar reads at
//! a glance. So this scenario simulates a game — banks that rise and fall, supply that climbs, rows
//! of production that fill and restart — and answers the two things a watcher can ask of the panels:
//! whose vision they are watching through, and which producer they want selected.
//!
//! The simulation is a pure function of game time, so an offline render of the same second is the
//! same image every time, and the preview's own clock is the only thing that moves it.
//!
//! Every measurement here is per-player and knows nothing about how many players there are, so the
//! same fake game drives a duel, two sides of two, two sides of four and a free-for-all of any
//! size. What changes with the shape is which surfaces the game has: two players are read from the
//! matchup bar, up to two a half from its stacked form, and anything wider from the corner team
//! cards.

use egui::{Color32, Rect, vec2};
use overlay_ui::observer::{
    CarriedUnitView, ControlGroupView, ControlGroupsPlayerView, ControlGroupsView,
    EconomyPlayerView, EconomyView, FightDegree, GraphGrouping, GraphLineView, GraphSeries,
    GraphsView, MapControlSideView, MapControlView, MatchupForm, MatchupPlayerView, MatchupView,
    MilitaryPlayerView, MilitaryView, ObserverView, OnScreenPlayerView, OnScreenUnitView,
    OnScreenView, ProductionIcon, ProductionItemView, ProductionPlayerView, ProductionProgressView,
    ProductionView, RaceView, ResourcesLeftView, SelectedUnitView, SelectionView, SeriesFormat,
    SeriesLogo, SeriesView, Significance, StatusColor, SubjectProgress, TeamCardPlayerView,
    TeamCardTotalsView, TeamCardView, TeamCardsView, TeamNames, TimelineEventKind,
    TimelineEventView, TimelineView, UnitResearchView, UnitStatusView, UnitUpgradeView,
    UpgradeEffect, WeaponDamageView, team_name,
};
use overlay_ui::shell::{MatchupStyle, PanelPrefs};
use serde::{Deserialize, Serialize};

use crate::host_knobs::PointerTarget;
use crate::knobs::Knobs as AllKnobs;

/// The most players a game of Brood War has, which is as many as anything here reports on.
const MAX_PLAYERS: usize = 8;

/// The longest name the game lets a player carry, which is what the bar's name slot has to survive.
const LONG_NAME: &str = "MaximumLengthName_24ch";

/// The longest title a lobby lets its host give a series, which is what the series line's title has
/// to survive.
const LONG_SERIES_TITLE: &str = "ShieldBattery Winter Marathon Invitational Grand F";

const _: () = assert!(LONG_SERIES_TITLE.len() == 50);

/// The names the fake game's players are given, in slot order.
const NAMES: [&str; MAX_PLAYERS] = [
    "Rhynso", "tec27", "Artosis", "Nyoken", "Sasin", "Dandy", "Cloudy", "KogeT",
];

/// The most characters a lobby lets a series side's name have.
const SIDE_NAME_LIMIT: usize = 24;

/// Two side names, as a host names a team league's sides.
const SIDE_NAMES: [&str; 2] = ["Nexus Esports", "Ironclad"];

/// Two side names as long as a lobby lets them be.
const LONG_SIDE_NAMES: [&str; 2] = ["Nexus Esports Academy II", "Ironclad Gaming Division"];

const _: () = assert!(LONG_SIDE_NAMES[0].len() == SIDE_NAME_LIMIT);
const _: () = assert!(LONG_SIDE_NAMES[1].len() == SIDE_NAME_LIMIT);

/// The most characters a lobby lets a display name have.
const DISPLAY_NAME_LIMIT: usize = 16;

/// The names a series' host shows the fake game's players under, in slot order, where they gave a
/// player one: handles in Korean and Chinese, which only the overlay's fallback faces carry, one as
/// long as a lobby lets a display name be, and players who keep their account names beside them.
const SAMPLE_DISPLAY_NAMES: [Option<&str>; MAX_PLAYERS] = [
    Some("흑운장"),
    Some("星际老王"),
    Some("[NXS] Rhynso.GG!"),
    None,
    Some("이제동"),
    Some("小胖"),
    None,
    Some("Bisu"),
];

/// Display names as long as a lobby lets them be, in Latin, Korean and Chinese, which set at three
/// different widths.
const LONG_DISPLAY_NAMES: [&str; 3] = [
    "MaxDisplayName16",
    "가나다라마바사아자차카타파하거너",
    "星际争霸老王星际争霸老王星际争霸",
];

const _: () = assert!(LONG_DISPLAY_NAMES[0].len() == DISPLAY_NAME_LIMIT);

/// Which names a series' host shows the fake game's players under.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug, Serialize, Deserialize)]
pub enum DisplayNames {
    /// None: every player keeps their account name.
    #[default]
    Off,
    /// [`SAMPLE_DISPLAY_NAMES`].
    Sample,
    /// Every player under a name as long as a lobby allows, from [`LONG_DISPLAY_NAMES`] in turn.
    Longest,
}

impl DisplayNames {
    const ALL: [DisplayNames; 3] = [
        DisplayNames::Off,
        DisplayNames::Sample,
        DisplayNames::Longest,
    ];

    fn label(self) -> &'static str {
        match self {
            DisplayNames::Off => "off",
            DisplayNames::Sample => "sample",
            DisplayNames::Longest => "longest",
        }
    }

    /// The name the player in slot `index` is shown under, where they have one.
    fn name(self, index: usize) -> Option<&'static str> {
        match self {
            DisplayNames::Off => None,
            DisplayNames::Sample => SAMPLE_DISPLAY_NAMES[index % MAX_PLAYERS],
            DisplayNames::Longest => Some(LONG_DISPLAY_NAMES[index % LONG_DISPLAY_NAMES.len()]),
        }
    }
}

/// How many points a graph line is drawn from. The panel is a few hundred points wide, so more
/// samples than this would be more line segments than there are pixels to draw them in.
const GRAPH_POINTS: usize = 120;

/// How often the fake game puts something on the timeline, in seconds of game time.
const EVENT_INTERVAL_SECS: u64 = 37;

/// How many events the fake game hands over at most: more than the panel has rows for, so the
/// feed scrolls, and what the replay plate's track is ticked with.
const TIMELINE_DEPTH: usize = 24;

/// What the fake game's timeline events are about, walked in turn: something is built, an upgrade
/// finishes, an expansion goes up, a fight is won decisively, a technology is started, workers are
/// killed, a fight goes even, a fight is narrowly won, a base falls.
const EVENT_KINDS: [(TimelineEventKind, Significance); 9] = [
    (TimelineEventKind::BuildingCompleted, Significance::Notable),
    (TimelineEventKind::UpgradeCompleted, Significance::Notable),
    (TimelineEventKind::ExpansionTaken, Significance::Key),
    (
        TimelineEventKind::FightWon {
            degree: FightDegree::Decisive,
            lost: 650,
            killed: 2475,
        },
        Significance::Key,
    ),
    (TimelineEventKind::TechStarted, Significance::Notable),
    (
        TimelineEventKind::WorkersKilled { count: 7 },
        Significance::Key,
    ),
    (
        TimelineEventKind::FightEven {
            lost: 1300,
            killed: 1175,
        },
        Significance::Notable,
    ),
    (
        TimelineEventKind::FightWon {
            degree: FightDegree::Close,
            lost: 900,
            killed: 1875,
        },
        Significance::Key,
    ),
    (TimelineEventKind::BaseDestroyed, Significance::Key),
];

/// What each race's production row is filled from: the units a player of that race is most often
/// making, by the id the game's own icon atlas is indexed with.
const ZERG_UNITS: [u16; 5] = [41, 37, 38, 43, 42];
const TERRAN_UNITS: [u16; 5] = [7, 0, 2, 5, 8];
const PROTOSS_UNITS: [u16; 5] = [64, 65, 66, 71, 69];

/// The buildings a player of each race keeps on a key: their production and their town hall, which
/// are the two every player of the race binds.
const ZERG_BUILDINGS: [u16; 2] = [0x8e, 0x83];
const TERRAN_BUILDINGS: [u16; 2] = [0x71, 0x6a];
const PROTOSS_BUILDINGS: [u16; 2] = [0xa0, 0x9a];

/// What each race carries its army around in, for the selection that is a loaded transport.
const ZERG_TRANSPORT: u16 = 0x2a;
const TERRAN_TRANSPORT: u16 = 0x0b;
const PROTOSS_TRANSPORT: u16 = 0x45;

/// What each race defends its bases with, for the selection that is a building with guns of its own.
const ZERG_DEFENSE: u16 = 0x92;
const TERRAN_DEFENSE: u16 = 0x7c;
const PROTOSS_DEFENSE: u16 = 0xa2;

/// The egg a larva turns into while it morphs, for the selection that is a unit on its way to
/// being another.
const ZERG_EGG: u16 = 0x24;

/// A mineral field, for the selection that is a resource.
const MINERAL_FIELD: u16 = 0xb0;

/// A carrier and the interceptors it builds in its hangar, for the selection that is a unit making
/// something inside itself.
const PROTOSS_CARRIER: u16 = 0x48;
const PROTOSS_INTERCEPTOR: u16 = 0x49;

/// What two high templar merge into, for the selection that is a unit still forming.
const PROTOSS_ARCHON: u16 = 0x44;

/// The names the game's English stat_txt gives the units and buildings above, by the same id.
fn unit_name(id: u16) -> Option<String> {
    let name = match id {
        0 => "Terran Marine",
        2 => "Terran Vulture",
        5 => "Terran Siege Tank",
        7 => "Terran SCV",
        8 => "Terran Wraith",
        SCIENCE_VESSEL => "Terran Science Vessel",
        TERRAN_TRANSPORT => "Terran Dropship",
        ZERG_EGG => "Zerg Egg",
        37 => "Zerg Zergling",
        38 => "Zerg Hydralisk",
        41 => "Zerg Drone",
        ZERG_TRANSPORT => "Zerg Overlord",
        43 => "Zerg Mutalisk",
        64 => "Protoss Probe",
        65 => "Protoss Zealot",
        66 => "Protoss Dragoon",
        PROTOSS_TRANSPORT => "Protoss Shuttle",
        PROTOSS_ARCHON => "Protoss Archon",
        71 => "Protoss Arbiter",
        PROTOSS_CARRIER => "Protoss Carrier",
        PROTOSS_INTERCEPTOR => "Protoss Interceptor",
        0x6a => "Terran Command Center",
        0x71 => "Terran Barracks",
        0x83 => "Zerg Hatchery",
        0x8e => "Zerg Spawning Pool",
        0x9a => "Protoss Nexus",
        0xa0 => "Protoss Gateway",
        ZERG_DEFENSE => "Zerg Sunken Colony",
        TERRAN_DEFENSE => "Terran Missile Turret",
        PROTOSS_DEFENSE => "Protoss Photon Cannon",
        MINERAL_FIELD => "Mineral Field (Type 1)",
        _ => return None,
    };
    Some(name.to_string())
}

/// What each race researches, as the game names it, for the timeline's research rows: two upgrades
/// and two technologies.
fn race_research(race: RaceView) -> ([&'static str; 2], [&'static str; 2]) {
    match race {
        RaceView::Zerg => (
            ["Metabolic Boost", "Zerg Missile Attacks"],
            ["Lurker Aspect", "Burrowing"],
        ),
        RaceView::Terran => (
            ["U-238 Shells", "Terran Infantry Weapons"],
            ["Stim Packs", "Tank Siege Mode"],
        ),
        RaceView::Protoss | RaceView::Random => (
            ["Singularity Charge", "Protoss Ground Weapons"],
            ["Psionic Storm", "Recall"],
        ),
    }
}

/// What one of the fake timeline's events is about: its icon's number and the name its row gives
/// it. A building for a building finished, the town hall for an expansion, the research for a
/// research, and a unit for everything told in units: what a fight was fought with, whose workers.
fn event_subject(kind: TimelineEventKind, race: RaceView, index: usize) -> (u16, Option<String>) {
    let units = race_units(race);
    let [production, town_hall] = race_buildings(race);
    let (upgrades, tech) = race_research(race);
    let unit = units[index % units.len()];
    match kind {
        TimelineEventKind::BuildingCompleted => (production, unit_name(production)),
        TimelineEventKind::ExpansionTaken
        | TimelineEventKind::BaseDestroyed
        | TimelineEventKind::BaseLost => (town_hall, unit_name(town_hall)),
        TimelineEventKind::UpgradeCompleted => (
            production,
            Some(upgrades[index % upgrades.len()].to_string()),
        ),
        TimelineEventKind::TechStarted | TimelineEventKind::TechCompleted => {
            (production, Some(tech[index % tech.len()].to_string()))
        }
        _ => (unit, unit_name(unit)),
    }
}

/// What the loaded transport is carrying, as each unit and the room it takes up: one of each size,
/// and short of the eight one holds, since a grid drawn to its last cell would not say whether the
/// panel draws the room or only what is in it.
const CARGO_UNITS: usize = 3;
const ZERG_CARGO: [(u16, u32); CARGO_UNITS] = [(103, 4), (38, 2), (37, 1)];
const TERRAN_CARGO: [(u16, u32); CARGO_UNITS] = [(5, 4), (2, 2), (0, 1)];
const PROTOSS_CARGO: [(u16, u32); CARGO_UNITS] = [(66, 4), (65, 2), (64, 1)];

/// How many more units the producing building has waiting behind the one on the way.
const QUEUED_UNITS: usize = 2;

/// Which slot of a player's control groups the two building groups start at, which is where a
/// player who binds their buildings at all puts them: after the armies they made with them.
const BUILDING_SLOT: usize = 4;

/// The fake game's knobs.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Knobs {
    /// Where the game's clock starts, in seconds. A live game counts up from here; a replay takes
    /// its clock from the fake replay instead, so the two never disagree on screen.
    pub start_secs: u32,
    /// How many players the fake game has.
    pub players: usize,
    /// How many players a side holds, filled in slot order: one side of this many, then the next.
    /// A size of one is a free-for-all, where every player is their own side, and a size that does
    /// not divide the player count leaves the last side short, the way a three-player game of two
    /// against one does.
    pub team_size: usize,
    /// What each player is playing, in slot order. A list rather than a fixed row of eight, so a
    /// knobs file written when the scenario had fewer slots still loads into this one.
    pub races: Vec<RaceView>,
    /// Which players left their race to chance, in slot order, which marks the race it resolved to
    /// on their chip. Listed for the same reason the races are.
    pub randoms: Vec<bool>,
    /// Whether the player on the left has lost supply they were already using, which is the one
    /// number on the bar that changes color.
    pub supply_blocked: bool,
    /// Whether the players carry the longest names the game allows, which is what proves a name
    /// slot elides rather than pushing the numbers beside it out of place.
    pub long_names: bool,
    /// How many entries each player's production row carries.
    pub production_depth: usize,
    /// How many of the ten number keys each player has a group on. The empty slots are the point:
    /// the panel draws all ten whether or not there is anything on them.
    pub control_groups: usize,
    /// How many units the watcher has selected. One of them is the panel's own case: a selection of
    /// one is the only one the game's console reads numbers out of, and a selection of none is what
    /// the panel spends most of a game showing.
    pub selection: usize,
    /// Whether what is selected is a building part way through making something, which is the
    /// reading a queue and a progress bar are drawn for. Takes the selection over from the count.
    pub selection_building: bool,
    /// Whether what is selected is a transport with an army inside it, which is the reading the
    /// carried units are drawn for. Takes the selection over from the count.
    pub selection_cargo: bool,
    /// Whether what is selected is a building that is itself still going up, which is the reading
    /// that names the building once rather than again as what it is making. Takes the selection
    /// over from the count.
    pub selection_constructing: bool,
    /// Whether what is selected is an egg part way through its morph, which is the reading that
    /// has one slot of what it is turning into and its carapace under that. Takes the selection
    /// over from the count.
    pub selection_morphing: bool,
    /// Whether what is selected is an archon its templar are still merging into, which is the
    /// reading that has the unit's progress as its own under a label saying it is being summoned.
    /// Takes the selection over from the count.
    pub selection_summoning: bool,
    /// Whether what is selected is a carrier building interceptors in its hangar, which is the
    /// reading of a unit with a queue that still has its kills and upgrades to read out. Takes the
    /// selection over from the count.
    pub selection_fighters: bool,
    /// Whether what is selected is a building with guns of its own and nothing on the way, which
    /// is the reading of a building with upgrades to read out. Takes the selection over from the
    /// count.
    pub selection_defense: bool,
    /// Whether what is selected is a mineral field with others stacked on it, which is the reading
    /// of what is left to mine in something with no hit points. Takes the selection over from the
    /// count.
    pub selection_resource: bool,
    /// Whether a lone selected unit or the transport has a status line, which is the reading that
    /// shares the owner's line with it.
    pub selection_status: bool,
    /// Whether the selection's units are under lasting spells, and some are hallucinations, which
    /// marks and fades their tiles.
    pub selection_spells: bool,
    /// Whether the game reports how much of the map each side holds. The game reports none for a
    /// game that is not two sides, so this is the switch that proves the bar disappears without one
    /// rather than drawing an empty share.
    pub map_control: bool,
    /// Whether the list of players under the minimap's vision button starts open, which is a state
    /// an offline render has no click to reach.
    pub vision_picker: bool,
    /// Whether the game is one of a series, whose scores and series line the bar carries, and its
    /// plate while the bar is not up.
    pub series: bool,
    /// What the series is called. Empty for a series nobody named, which leaves the line its
    /// format and game number alone.
    pub series_title: String,
    /// How many games the series has: the most it can last when it ends once a side has won more
    /// than half of them, and exactly how many it plays when `series_play_all`.
    pub series_length: u32,
    /// Whether the series plays all its games whatever the score.
    pub series_play_all: bool,
    /// Whether the series has no set length, which leaves `series_length` and `series_play_all`
    /// unread.
    pub series_open_ended: bool,
    /// Which game of the series this is, counting from one.
    pub series_game: u32,
    /// Each side's score going into this game: the side listed first, then the other.
    pub series_scores: [u32; 2],
    /// The series' lines for the casters, in order. Empty for a line that is not set.
    pub series_line1: String,
    pub series_line2: String,
    /// Which sample logo the series carries, if any.
    pub series_logo: SampleLogo,
    /// What the host named each side of the series: the side listed first, then the other. Empty
    /// for a side they left unnamed.
    pub series_side_names: [String; 2],
    /// Which names the series' host shows the players under in place of their account names.
    pub display_names: DisplayNames,
}

/// The most characters a lobby lets a caster's line have.
const CASTER_LINE_LIMIT: usize = 60;

/// Two caster lines short enough to share a row of the bar's tab.
const SHORT_LINES: [&str; 2] = ["Casters  Alice & Bob", "Observer  Carol"];

/// Two caster lines as long as a lobby lets them be, which take a row each and run out of room.
const LONG_LINES: [&str; 2] = [
    "Casters  Artosis & Tasteless with special guest Nyoken here!",
    "Observer  Cloudy, Stage  Upper bracket semifinals, day three",
];

const _: () = assert!(LONG_LINES[0].len() == CASTER_LINE_LIMIT);
const _: () = assert!(LONG_LINES[1].len() == CASTER_LINE_LIMIT);

/// A sample logo for a series, drawn here rather than loaded so a render needs nothing from outside.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug, Serialize, Deserialize)]
pub enum SampleLogo {
    #[default]
    None,
    /// A square emblem.
    Square,
    /// A wordmark four times as wide as it is tall, the widest the logo's box takes whole.
    Wide,
}

impl SampleLogo {
    pub const ALL: [SampleLogo; 3] = [SampleLogo::None, SampleLogo::Square, SampleLogo::Wide];

    fn label(self) -> &'static str {
        match self {
            SampleLogo::None => "none",
            SampleLogo::Square => "square",
            SampleLogo::Wide => "wide",
        }
    }

    /// The logo's size in pixels as the server would hand it over: rasterized to fit four times the
    /// box it is drawn in.
    fn source_size(self) -> Option<[u32; 2]> {
        match self {
            SampleLogo::None => None,
            SampleLogo::Square => Some([144, 144]),
            SampleLogo::Wide => Some([576, 144]),
        }
    }

    /// The color of the logo at `(u, v)`, its width and height each counted from 0 to 1, or nothing
    /// where it is clear.
    fn paint(self, u: f32, v: f32) -> Option<Color32> {
        const GOLD: Color32 = Color32::from_rgb(0xff, 0xc1, 0x3a);
        const NAVY: Color32 = Color32::from_rgb(0x12, 0x2a, 0x55);
        const WHITE: Color32 = Color32::from_rgb(0xf4, 0xf6, 0xfa);
        // A shield of gold rimmed around a navy field with a white chevron on it.
        let emblem = |u: f32, v: f32| {
            let (x, y) = (u - 0.5, v - 0.5);
            let inside = |inset: f32| {
                let half = 0.46 - inset;
                x.abs() <= half && y >= -half && y <= half * 0.2 + (half - x.abs()) * 0.6
            };
            if !inside(0.0) {
                return None;
            }
            if !inside(0.07) {
                return Some(GOLD);
            }
            let chevron = (y - 0.12 + x.abs() * 0.8).abs() < 0.08;
            Some(if chevron { WHITE } else { NAVY })
        };
        match self {
            SampleLogo::None => None,
            SampleLogo::Square => emblem(u, v),
            SampleLogo::Wide => {
                // The emblem in the wordmark's first quarter, then "letters" of the name beside it.
                let x = u * 4.0;
                if x < 1.0 {
                    return emblem(x, v);
                }
                let letter = ((x - 1.15) / 0.36).floor();
                let within = (x - 1.15) / 0.36 - letter;
                let tall = (0.0..7.0).contains(&letter) && within < 0.72;
                let band = if letter as i32 % 3 == 1 { 0.22 } else { 0.3 };
                (tall && (v - 0.5).abs() < band).then_some(if letter < 3.0 { GOLD } else { WHITE })
            }
        }
    }

    /// The logo drawn `size` pixels across, sampled four times a pixel each way so its edges are
    /// smoothed the way a rasterized upload's are.
    fn image(self, [width, height]: [usize; 2]) -> egui::ColorImage {
        const SAMPLES: usize = 4;
        let mut pixels = Vec::with_capacity(width * height);
        for y in 0..height {
            for x in 0..width {
                let mut sum = [0.0f32; 4];
                for sy in 0..SAMPLES {
                    for sx in 0..SAMPLES {
                        let u = (x as f32 + (sx as f32 + 0.5) / SAMPLES as f32) / width as f32;
                        let v = (y as f32 + (sy as f32 + 0.5) / SAMPLES as f32) / height as f32;
                        if let Some(color) = self.paint(u, v) {
                            let [r, g, b, a] = color.to_array();
                            for (total, channel) in sum.iter_mut().zip([r, g, b, a]) {
                                *total += f32::from(channel);
                            }
                        }
                    }
                }
                let count = (SAMPLES * SAMPLES) as f32;
                let [r, g, b, a] = sum.map(|total| (total / count).round() as u8);
                pixels.push(Color32::from_rgba_premultiplied(r, g, b, a));
            }
        }
        egui::ColorImage::new([width, height], pixels)
    }
}

impl Default for Knobs {
    fn default() -> Knobs {
        Knobs {
            start_secs: 612,
            players: 2,
            team_size: 1,
            // Every race within the first four slots, so a two-against-two game shows all four
            // chips side by side.
            races: vec![
                RaceView::Zerg,
                RaceView::Terran,
                RaceView::Protoss,
                RaceView::Random,
                RaceView::Terran,
                RaceView::Protoss,
                RaceView::Zerg,
                RaceView::Terran,
            ],
            // One random pick on each side of a two-against-two game, beside the chips that show
            // none.
            randoms: vec![false, true, true, false],
            supply_blocked: false,
            long_names: false,
            production_depth: 6,
            control_groups: 6,
            selection: 1,
            selection_building: false,
            selection_cargo: false,
            selection_constructing: false,
            selection_morphing: false,
            selection_summoning: false,
            selection_fighters: false,
            selection_defense: false,
            selection_resource: false,
            selection_status: false,
            selection_spells: false,
            map_control: true,
            vision_picker: false,
            series: false,
            series_title: "Grand Final".to_string(),
            series_length: 3,
            series_play_all: false,
            series_open_ended: false,
            series_game: 2,
            series_scores: [1, 0],
            series_line1: String::new(),
            series_line2: String::new(),
            series_logo: SampleLogo::None,
            series_side_names: [String::new(), String::new()],
            display_names: DisplayNames::Off,
        }
    }
}

impl Knobs {
    /// How many players the fake game actually has, whatever a knobs file asked for.
    fn player_count(&self) -> usize {
        self.players.clamp(2, MAX_PLAYERS)
    }

    /// What a slot is playing, for a slot a shorter knobs file said nothing about.
    fn race(&self, index: usize) -> RaceView {
        self.races.get(index).copied().unwrap_or_default()
    }

    /// Whether a slot left its race to chance, for a slot a shorter knobs file said nothing about.
    fn random(&self, index: usize) -> bool {
        self.randoms.get(index).copied().unwrap_or_default()
    }

    /// Grows the race lists to cover every slot, so the knob panel has one to hand out per player.
    fn fill_races(&mut self) {
        let wanted = self.player_count();
        while self.races.len() < wanted {
            self.races.push(RaceView::default());
        }
        while self.randoms.len() < wanted {
            self.randoms.push(false);
        }
    }

    /// How many players a side holds, whatever a knobs file asked for.
    fn team_size(&self) -> usize {
        self.team_size.clamp(1, self.player_count())
    }

    /// Which side a player is on, counting from one: the slots are dealt out a side at a time, the
    /// way a lobby lays a team game out.
    fn team_of(&self, index: usize) -> u8 {
        (index / self.team_size()) as u8 + 1
    }

    /// How many sides the game has, the last of them short where the size does not divide the
    /// players.
    fn team_count(&self) -> usize {
        self.player_count().div_ceil(self.team_size())
    }

    /// The slots on one side, in slot order.
    fn side(&self, team: u8) -> Vec<usize> {
        (0..self.player_count())
            .filter(|index| self.team_of(*index) == team)
            .collect()
    }

    /// Whether this game has sides worth telling apart from the players on them, which is what
    /// decides whether the graphs panel has two groupings to offer.
    fn has_teams(&self) -> bool {
        self.team_count() > 1 && self.team_size() > 1
    }
}

/// What the fake game remembers between frames: everything the panels can change about it.
pub struct State {
    /// Whose vision the watcher is on, by player id. The game answers a vision toggle by changing
    /// what it shows; here there is nothing to show, so the panels' own state is the answer.
    vision: [bool; MAX_PLAYERS],
    pub show_entire_map: bool,
    /// The last production entry a click asked to be selected, which the knob panel reads back: the
    /// preview has no units to select, so the ask is all there is to see.
    pub last_selection: Option<(u8, usize)>,
    /// Whether the list of players under the minimap's vision button has been opened for a preset
    /// that asks for it. Once, so a watcher in the live preview can close it again.
    pub vision_picker_opened: bool,
    /// The series' sample logo as the host would hand it over: which one, the density it was drawn
    /// for, and its texture.
    logo: Option<(SampleLogo, f32, egui::TextureHandle)>,
}

impl State {
    pub fn new() -> State {
        State {
            vision: [true; MAX_PLAYERS],
            show_entire_map: false,
            last_selection: None,
            vision_picker_opened: false,
            logo: None,
        }
    }

    /// Readies the texture of the sample logo `logo` on `ctx`, drawn at the pixel size the panels
    /// draw it at, the way the game DLL scales an uploaded logo ahead of time for its screen.
    pub fn prepare_logo(&mut self, ctx: &egui::Context, logo: SampleLogo) {
        let pixels_per_point = ctx.pixels_per_point();
        if self
            .logo
            .as_ref()
            .is_some_and(|(kind, density, _)| *kind == logo && *density == pixels_per_point)
        {
            return;
        }
        self.logo = logo.source_size().map(|source| {
            let size = overlay_ui::observer::series_logo_size(source) * pixels_per_point;
            let image = logo.image([size.x.ceil() as usize, size.y.ceil() as usize]);
            let texture =
                ctx.load_texture("sample_series_logo", image, egui::TextureOptions::LINEAR);
            (logo, pixels_per_point, texture)
        });
    }

    /// The sample logo readied last, as the panels are handed it.
    fn logo(&self) -> Option<SeriesLogo> {
        self.logo.as_ref().map(|(_, _, texture)| {
            let [width, height] = texture.size();
            SeriesLogo {
                texture: texture.id(),
                size: [width as u32, height as u32],
            }
        })
    }

    /// Answers a vision toggle the way the game does, by changing what the watcher is shown.
    pub fn toggle_vision(&mut self, player_id: u8) {
        if let Some(vision) = self.vision.get_mut(player_id as usize) {
            *vision = !*vision;
        }
    }

    pub fn note_selection(&mut self, player_id: u8, item: usize) {
        self.last_selection = Some((player_id, item));
    }
}

/// Which lines the graphs panel is being asked for.
#[derive(Copy, Clone)]
pub struct GraphRequest {
    pub series: GraphSeries,
    pub per_player: bool,
}

/// Builds the view the game would hand the overlay at `game_secs` into the game.
pub fn build_view(
    knobs: &Knobs,
    state: &State,
    is_replay: bool,
    game_secs: u64,
    graphs: GraphRequest,
) -> ObserverView {
    let t = game_secs as f64;
    let players = knobs.player_count();
    let side_names = knobs.series_side_names.each_ref().map(|name| {
        let name = name.trim();
        (!name.is_empty()).then(|| name.to_string())
    });
    let matchup = MatchupView {
        players: (0..players)
            .map(|index| matchup_player(knobs, state, index, t))
            .collect(),
        elapsed_secs: game_secs,
        is_replay,
        series: knobs.series.then(|| SeriesView {
            title: (!knobs.series_title.is_empty()).then(|| knobs.series_title.clone()),
            format: if knobs.series_open_ended {
                SeriesFormat::OpenEnded
            } else {
                SeriesFormat::BestOf {
                    length: knobs.series_length,
                    play_all: knobs.series_play_all,
                }
            },
            game_number: knobs.series_game,
            scores: knobs.series_scores,
            lines: [&knobs.series_line1, &knobs.series_line2]
                .into_iter()
                .map(|line| line.trim())
                .filter(|line| !line.is_empty())
                .map(str::to_string)
                .collect(),
            logo: state.logo(),
            side_names,
        }),
    };
    let team_names = matchup.team_names();
    ObserverView {
        show_entire_map: state.show_entire_map,
        // The corner cards carry the players the bar gave up, so they are built for exactly the
        // games the bar has no halves for.
        team_cards: (matchup.form() == MatchupForm::ClockOnly)
            .then(|| team_cards(knobs, &matchup, t)),
        matchup,
        economy: EconomyView {
            players: (0..players)
                .map(|index| economy_player(knobs, state, index, t))
                .collect(),
        },
        military: MilitaryView {
            players: (0..players)
                .map(|index| military_player(knobs, state, index, t))
                .collect(),
        },
        graphs: graphs_view(knobs, graphs, game_secs, &team_names),
        timeline: TimelineView {
            events: timeline_events(knobs, game_secs),
        },
        production: ProductionView {
            players: (0..players)
                .map(|index| production_player(knobs, index, t))
                .collect(),
        },
        control_groups: ControlGroupsView {
            players: (0..players)
                .map(|index| control_groups_player(knobs, state, index, t))
                .collect(),
            default_player: None,
        },
        selection: selection(knobs, t),
        map_control: knobs.map_control.then(|| map_control(t)),
        on_screen: on_screen(knobs, state, t),
    }
}

/// The status line the game DLL reads out of the English stat_txt for a unit with a parasite on it,
/// where the knobs ask for one.
fn status_line(knobs: &Knobs) -> Option<UnitStatusView> {
    knobs.selection_status.then(|| UnitStatusView {
        text: "Parasite Detected".to_string(),
        color: StatusColor::Green,
    })
}

/// What the knobs put on the unit at `index` of the selection where they ask for spells.
#[derive(Default)]
struct Spells {
    hallucination: bool,
    parasited: bool,
    blind: bool,
}

/// The spells on the unit at `index` of the selection, where the knobs ask for them: a few of a full
/// selection's units under each, scattered over both rows, one under both lasting spells, and the
/// first under a spell so a lone unit is marked too.
fn spells(knobs: &Knobs, index: usize) -> Spells {
    if !knobs.selection_spells {
        return Spells::default();
    }
    Spells {
        hallucination: matches!(index, 3 | 6 | 10),
        parasited: matches!(index, 0 | 9),
        blind: matches!(index, 5 | 9),
    }
}

/// The name every panel puts on a player: the one the series' host shows them under where the knobs
/// give them one, and their account name otherwise.
fn player_name(knobs: &Knobs, index: usize) -> String {
    if let Some(name) = knobs.display_names.name(index) {
        return name.to_string();
    }
    if knobs.long_names {
        LONG_NAME.to_string()
    } else {
        NAMES[index % NAMES.len()].to_string()
    }
}

/// Minerals and gas gathered per minute.
fn income(index: usize, t: f64) -> (u32, u32) {
    let ramp = (t / 240.0).min(1.0);
    (
        (320.0 + 620.0 * ramp) as u32 + wave(index as f64 * 1.7, t, 0.021, 140.0),
        (60.0 + 260.0 * ramp) as u32 + wave(index as f64 * 2.3 + 1.0, t, 0.019, 90.0),
    )
}

/// How many workers a player owns, and how many of them are standing still.
fn workers(index: usize, t: f64) -> (u32, u32) {
    let count = (8.0 + t / 9.0).min(62.0) as u32 + index as u32;
    // Idle workers come and go, so the panel is judged both with the count on screen and without
    // it: a footnote that is always there is one nobody reads.
    let idle = wave(index as f64 * 3.1, t, 0.06, 7.0).saturating_sub(2);
    (count, idle)
}

/// What a player's standing army cost to build, in each resource.
fn army(index: usize, t: f64) -> (u32, u32) {
    let ramp = (t / 420.0).min(1.4);
    (
        (900.0 * ramp) as u32 + wave(index as f64 * 1.1, t, 0.014, 900.0),
        (420.0 * ramp) as u32 + wave(index as f64 * 2.7, t, 0.012, 520.0),
    )
}

/// Units killed and lost, which only ever climb.
fn unit_trade(index: usize, t: f64) -> (u32, u32) {
    let killed = (t / 11.0) as u32 + index as u32 * 4;
    let lost = (t / 13.0) as u32 + index as u32 * 3;
    (killed, lost)
}

/// Workers killed and lost, which climb far more slowly than the army does.
fn worker_trade(index: usize, t: f64) -> (u32, u32) {
    ((t / 95.0) as u32 + index as u32, (t / 140.0) as u32)
}

fn economy_player(knobs: &Knobs, state: &State, index: usize, t: f64) -> EconomyPlayerView {
    let (minerals_per_minute, gas_per_minute) = income(index, t);
    let (workers, idle_workers) = workers(index, t);
    EconomyPlayerView {
        name: player_name(knobs, index),
        team: knobs.team_of(index),
        color: overlay_ui::kit::theme::player_color(index),
        vision: state.vision[index],
        race: knobs.race(index),
        minerals_per_minute,
        gas_per_minute,
        workers,
        idle_workers,
        income_trend: income_trend(index, t),
    }
}

/// How much a player's income has moved over the last minute: what the income stand-in climbed by
/// since a minute ago, once there has been a minute.
fn income_trend(index: usize, t: f64) -> Option<i32> {
    (t >= 120.0).then(|| {
        let now = income(index, t);
        let then = income(index, t - 60.0);
        (now.0 + now.1) as i32 - (then.0 + then.1) as i32
    })
}

fn military_player(knobs: &Knobs, state: &State, index: usize, t: f64) -> MilitaryPlayerView {
    let (army_minerals, army_gas) = army(index, t);
    let (units_killed, units_lost) = unit_trade(index, t);
    let (worker_kills, worker_losses) = worker_trade(index, t);
    MilitaryPlayerView {
        name: player_name(knobs, index),
        team: knobs.team_of(index),
        color: overlay_ui::kit::theme::player_color(index),
        vision: state.vision[index],
        race: knobs.race(index),
        army_minerals,
        army_gas,
        units_killed,
        units_lost,
        worker_kills,
        worker_losses,
    }
}

/// What of every player's army the fake camera has in view: a share of it that swells and shrinks
/// as the view drifts over it, out of step with every other player's, spread over the race's units
/// in halving shares so a few kinds make up most of it. Each army stands in two clumps that drift
/// across the view, so grouping has something to split. Each unit's bar is a 31-pixel one hung under
/// it as on a view of the map 480 pixels tall.
fn on_screen(knobs: &Knobs, state: &State, t: f64) -> OnScreenView {
    let mut view = OnScreenView::default();
    let mut kind_index = std::collections::BTreeMap::new();
    for index in 0..knobs.player_count() {
        for &unit in race_units(knobs.race(index)).iter() {
            kind_index.entry(unit).or_insert(0);
        }
    }
    // Nothing here has the game's own icon atlas, so every tile draws its code; nor its ranks, so
    // the kinds go in the order of their ids.
    for (position, (&unit, slot)) in kind_index.iter_mut().enumerate() {
        *slot = position;
        view.kinds.push(ProductionIcon {
            texture: None,
            index: unit,
            size: None,
            margin: 0.0,
            wireframe: None,
        });
    }
    for index in 0..knobs.player_count() {
        view.players.push(OnScreenPlayerView {
            name: player_name(knobs, index),
            color: overlay_ui::kit::theme::player_color(index),
            vision: state.vision[index],
        });
        let (army_minerals, _) = army(index, t);
        let share = (t / 9.0 + index as f64 * 1.7).sin() * 0.5 + 0.5;
        let mut left = (f64::from(army_minerals) / 60.0 * share) as u32;
        let race_units = race_units(knobs.race(index));
        let clumps = [
            egui::pos2(
                0.2 + 0.6 * fraction(index as f64 * 0.37 + t / 40.0),
                0.3 + 0.45 * fraction(index as f64 * 0.53 + t / 55.0),
            ),
            egui::pos2(
                0.1 + 0.8 * fraction(index as f64 * 0.71 + t / 47.0),
                0.25 + 0.5 * fraction(index as f64 * 0.29 + t / 61.0),
            ),
        ];
        let mut serial = 0usize;
        for slot in 0..race_units.len() {
            let count = if slot == race_units.len() - 1 {
                left
            } else {
                left.div_ceil(2)
            };
            left -= count;
            let kind = kind_index[&race_units[(slot + index) % race_units.len()]];
            for _ in 0..count {
                serial += 1;
                let clump = clumps[serial % 3 / 2];
                let spot = clump
                    + vec2(
                        0.05 * (fraction(serial as f64 * 0.618) - 0.5),
                        0.06 * (fraction(serial as f64 * 0.382) - 0.5),
                    );
                view.units.push(OnScreenUnitView {
                    id: view.units.len() as u32,
                    player: index,
                    kind: Some(kind),
                    cargo: Vec::new(),
                    job: None,
                    orders: None,
                    position: spot,
                    bounds: Rect::from_center_size(spot, vec2(0.01, 0.018)),
                    top: spot.y - 0.03,
                });
            }
        }
    }
    view
}

/// The graphs panel's lines, of whichever thing the watcher asked to see them of, a side's labelled
/// with what `team_names` calls it.
///
/// A game with one player per side has only one answer, so the panel is told there is no grouping
/// to name rather than titled with a distinction it does not have.
fn graphs_view(
    knobs: &Knobs,
    request: GraphRequest,
    game_secs: u64,
    team_names: &TeamNames,
) -> GraphsView {
    let has_teams = knobs.has_teams();
    let per_player = request.per_player || !has_teams;
    let lines = if per_player {
        (0..knobs.player_count())
            .map(|index| GraphLineView {
                label: player_name(knobs, index),
                color: overlay_ui::kit::theme::player_color(index),
                values: series_values(knobs, &[index], request.series, game_secs),
            })
            .collect()
    } else {
        (1..=knobs.team_count() as u8)
            .map(|team| {
                let side = knobs.side(team);
                GraphLineView {
                    label: team_name(team_names, team),
                    // A side's line takes the color of the player at the top of its block in every
                    // other panel, which is the only color on screen that already stands for it.
                    color: overlay_ui::kit::theme::player_color(side.first().copied().unwrap_or(0)),
                    values: series_values(knobs, &side, request.series, game_secs),
                }
            })
            .collect()
    };
    GraphsView {
        series: request.series,
        span_secs: game_secs as u32,
        lines,
        grouping: has_teams.then_some(if per_player {
            GraphGrouping::Players
        } else {
            GraphGrouping::Teams
        }),
    }
}

/// One line's samples, summed over the players it is a line for and evenly spaced over the whole
/// game so far.
///
/// The fake game keeps no history: every measurement is a function of game time, so its history is
/// that function evaluated backwards, which is what keeps an offline render of the same second the
/// same image every time.
fn series_values(
    knobs: &Knobs,
    members: &[usize],
    series: GraphSeries,
    game_secs: u64,
) -> Vec<f32> {
    let points = GRAPH_POINTS.min(game_secs as usize + 1).max(2);
    (0..points)
        .map(|point| {
            let t = game_secs as f64 * point as f64 / (points - 1) as f64;
            members
                .iter()
                .map(|index| sample(knobs, *index, series, t))
                .sum()
        })
        .collect()
}

/// What one player's measurement is worth at `t` seconds into the game.
fn sample(knobs: &Knobs, index: usize, series: GraphSeries, t: f64) -> f32 {
    match series {
        GraphSeries::ArmyValue => {
            let (minerals, gas) = army(index, t);
            (minerals + gas) as f32
        }
        GraphSeries::Income => {
            let (minerals, gas) = income(index, t);
            (minerals + gas) as f32
        }
        GraphSeries::Supply => supply(knobs, index, t).0 as f32,
        GraphSeries::Workers => workers(index, t).0 as f32,
        GraphSeries::Kills => unit_trade(index, t).0 as f32,
    }
}

/// What the fake game has put on the timeline by `game_secs`, newest first.
fn timeline_events(knobs: &Knobs, game_secs: u64) -> Vec<TimelineEventView> {
    let players = knobs.player_count() as u64;
    let count = game_secs / EVENT_INTERVAL_SECS;
    (0..count)
        .rev()
        .take(TIMELINE_DEPTH)
        .map(|index| {
            let player = (index % players) as usize;
            let (kind, significance) = EVENT_KINDS[(index / players) as usize % EVENT_KINDS.len()];
            let (subject, name) = event_subject(kind, knobs.race(player), index as usize);
            TimelineEventView {
                secs: (index + 1) * EVENT_INTERVAL_SECS,
                color: overlay_ui::kit::theme::player_color(player),
                kind,
                significance,
                icon: Some(ProductionIcon {
                    texture: None,
                    index: subject,
                    size: None,
                    margin: 0.0,
                    wireframe: None,
                }),
                name: name.filter(|_| kind.names_its_subject()),
                team: knobs.has_teams().then(|| knobs.team_of(player)),
                position: None,
            }
        })
        .collect()
}

/// How much of the map each side holds, which swings back and forth as the fake game is fought.
fn map_control(t: f64) -> MapControlView {
    MapControlView {
        left: MapControlSideView {
            color: overlay_ui::kit::theme::player_color(0),
            share: (0.28 + 0.24 * ((t * 0.008).sin() * 0.5 + 0.5)) as f32,
        },
        right: MapControlSideView {
            color: overlay_ui::kit::theme::player_color(1),
            share: (0.26 + 0.26 * ((t * 0.011 + 1.4).sin() * 0.5 + 0.5)) as f32,
        },
    }
}

/// The icons a player of this race's rows are filled from.
fn race_units(race: RaceView) -> [u16; 5] {
    match race {
        RaceView::Zerg => ZERG_UNITS,
        RaceView::Terran => TERRAN_UNITS,
        RaceView::Protoss | RaceView::Random => PROTOSS_UNITS,
    }
}

/// The buildings a player of this race's building groups are filled from.
fn race_buildings(race: RaceView) -> [u16; 2] {
    match race {
        RaceView::Zerg => ZERG_BUILDINGS,
        RaceView::Terran => TERRAN_BUILDINGS,
        RaceView::Protoss | RaceView::Random => PROTOSS_BUILDINGS,
    }
}

fn matchup_player(knobs: &Knobs, state: &State, index: usize, t: f64) -> MatchupPlayerView {
    let (supply_used, supply_max) = supply(knobs, index, t);
    MatchupPlayerView {
        player_id: index as u8,
        team: knobs.team_of(index),
        name: player_name(knobs, index),
        color: overlay_ui::kit::theme::player_color(index),
        race: knobs.race(index),
        random: knobs.random(index),
        vision: state.vision[index],
        minerals: wave(index as f64 * 2.1, t, 0.017, 1150.0),
        gas: wave(index as f64 * 1.3 + 2.0, t, 0.023, 780.0),
        supply_used,
        supply_max,
        workers: workers(index, t).0,
        apm: apm(index, t),
    }
}

/// A player's rate, the first player's with the busy fights' spikes past a thousand that a fixed
/// cell has to hold.
fn apm(index: usize, t: f64) -> u32 {
    let scale = if index == 0 { 1200.0 } else { 160.0 };
    90 + wave(index as f64 * 0.7, t, 0.09, scale)
}

/// The two corner cards, built from the same players the bar would have carried, cut where the bar
/// would have cut them.
fn team_cards(knobs: &Knobs, matchup: &MatchupView, t: f64) -> TeamCardsView {
    TeamCardsView {
        teams: matchup
            .halves()
            .each()
            .into_iter()
            .filter(|(_, members)| !members.is_empty())
            .map(|(team, members)| TeamCardView {
                team,
                players: members
                    .iter()
                    .map(|player| TeamCardPlayerView {
                        player_id: player.player_id,
                        name: player.name.clone(),
                        color: player.color,
                        race: player.race,
                        random: player.random,
                        vision: player.vision,
                        minerals: player.minerals,
                        gas: player.gas,
                        supply_used: player.supply_used,
                        supply_max: player.supply_max,
                        apm: player.apm,
                    })
                    .collect(),
                // Only a card that stands for a side has anything to sum: a half of a free-for-all
                // is players who happen to share a corner, not a side with totals of its own.
                totals: team.map(|team| team_totals(knobs, team, t)),
            })
            .collect(),
    }
}

/// What one side has between them.
fn team_totals(knobs: &Knobs, team: u8, t: f64) -> TeamCardTotalsView {
    let mut totals = TeamCardTotalsView::default();
    for index in knobs.side(team) {
        let (minerals, gas) = income(index, t);
        totals.minerals_per_minute += minerals;
        totals.gas_per_minute += gas;
        let (army_minerals, army_gas) = army(index, t);
        totals.army_minerals += army_minerals;
        totals.army_gas += army_gas;
        totals.workers += workers(index, t).0;
        let (killed, lost) = unit_trade(index, t);
        totals.units_killed += killed;
        totals.units_lost += lost;
    }
    totals
}

/// Supply as it is shown: what is used, and what there is room for.
fn supply(knobs: &Knobs, index: usize, t: f64) -> (u32, u32) {
    let used = ((9.0 + t / 5.5) as u32 + index as u32 * 3).min(200);
    // A block is supply that was there and is not any more — a razed depot, a dead overlord — which
    // is the only way used supply ends up over the cap.
    if knobs.supply_blocked && index == 0 {
        return (used, used.saturating_sub(2));
    }
    let slack = 6 + wave(index as f64, t, 0.05, 12.0);
    (used, (used + slack).min(200))
}

fn production_player(knobs: &Knobs, index: usize, t: f64) -> ProductionPlayerView {
    let units = race_units(knobs.race(index));
    let items = (0..knobs.production_depth)
        .map(|slot| {
            let unit = units[(slot + index) % units.len()];
            ProductionItemView {
                // Nothing here has the game's own icon atlas, so every tile draws its number.
                icon: ProductionIcon {
                    texture: None,
                    index: unit,
                    size: None,
                    margin: 0.0,
                    wireframe: None,
                },
                count: 1 + ((t / 7.0) as u32 + slot as u32) % 4,
                progress: fraction(t * (0.13 + 0.05 * slot as f64) + index as f64 * 0.4),
            }
        })
        .collect();
    ProductionPlayerView {
        player_id: index as u8,
        team: knobs.team_of(index),
        color: overlay_ui::kit::theme::player_color(index),
        items,
    }
}

/// What a player has bound to their number keys: the first few of the ten, so the panel is judged
/// with empty slots on it as well as full ones.
///
/// Every form a slot takes is dealt to someone, because a panel that only ever showed armies of one
/// unit would be judged on the easy half of its job: two of the slots hold a building, which the
/// game only lets one of on a key and which is drawn without a count, and every fourth slot holds a
/// mix of two units, which is drawn as both.
fn control_groups_player(
    knobs: &Knobs,
    state: &State,
    index: usize,
    t: f64,
) -> ControlGroupsPlayerView {
    let units = race_units(knobs.race(index));
    let buildings = race_buildings(knobs.race(index));
    let icon = |id: u16| ProductionIcon {
        texture: None,
        index: id,
        size: None,
        margin: 0.0,
        wireframe: None,
    };
    let groups = (0..knobs.control_groups.min(10))
        .map(|slot| {
            let building = slot.checked_sub(BUILDING_SLOT).filter(|&of| of < 2);
            ControlGroupView {
                // Key `0` sits at the end of the number row, which is where the tenth group goes.
                key: ((slot + 1) % 10) as u8,
                icon: icon(match building {
                    Some(of) => buildings[of],
                    None => units[(slot + index) % units.len()],
                }),
                combo: (building.is_none() && slot % 4 == 3)
                    .then(|| icon(units[(slot + index + 1) % units.len()])),
                count: match building {
                    Some(_) => 1,
                    None => 1 + wave(slot as f64 * 1.9 + index as f64, t, 0.031, 11.0),
                },
                building: building.is_some(),
                // Every third group goes untouched, which is what proves a stale one is told apart
                // from a live one at a glance rather than only by reading it.
                stale: (slot + index) % 3 == 2,
            }
        })
        .collect();
    ControlGroupsPlayerView {
        player_id: index as u8,
        color: overlay_ui::kit::theme::player_color(index),
        vision: state.vision[index],
        groups,
    }
}

/// What the watcher has selected: units of the first player's own army, with health, shields and
/// energy that move the way a fight moves them.
///
/// Every reading the panel has is reachable from here, because each of them is a different layout:
/// no units at all, an army the panel draws as its grid alone, one unit read out as numbers, a
/// building part way through something, a carrier building interceptors, an egg part way through
/// its morph, an archon still forming, a building with guns, and a transport with an army inside
/// it.
///
/// A selection of one is the only one whose numbers are read out, so it is dealt both a shield and
/// an energy pool: the rows only some units have are the ones a layout gets wrong.
fn selection(knobs: &Knobs, t: f64) -> SelectionView {
    let owner = 0;
    if knobs.selection_building {
        return SelectionView {
            units: vec![producing_building(knobs, owner, t)],
        };
    }
    if knobs.selection_cargo {
        return SelectionView {
            units: vec![loaded_transport(knobs, owner, t)],
        };
    }
    if knobs.selection_constructing {
        return SelectionView {
            units: vec![building_going_up(knobs, owner, t)],
        };
    }
    if knobs.selection_morphing {
        return SelectionView {
            units: vec![morphing_egg(knobs, owner, t)],
        };
    }
    if knobs.selection_summoning {
        return SelectionView {
            units: vec![summoning_archon(knobs, owner, t)],
        };
    }
    if knobs.selection_fighters {
        return SelectionView {
            units: vec![carrier_building_interceptors(knobs, owner, t)],
        };
    }
    if knobs.selection_defense {
        return SelectionView {
            units: vec![defense_building(knobs, owner, t)],
        };
    }
    if knobs.selection_resource {
        return SelectionView {
            units: vec![stacked_minerals(t)],
        };
    }
    let units = race_units(knobs.race(owner));
    let buildings = race_buildings(knobs.race(owner));
    let count = knobs.selection.min(SelectionView::MAX_UNITS);
    SelectionView {
        units: (0..count)
            .map(|index| {
                // A selection large enough to be an army has the building a player drags a box over
                // their own base to pick up, which has neither shields nor energy of its own.
                let building = index == BUILDING_SLOT && count > BUILDING_SLOT;
                let full_health = if building {
                    750
                } else {
                    80 + 40 * index as u32
                };
                let id = if building {
                    buildings[0]
                } else if count == 1 {
                    lone_unit(knobs.race(owner))
                } else {
                    units[index % units.len()]
                };
                SelectedUnitView {
                    icon: unit_icon(id),
                    name: unit_name(id),
                    owner_color: overlay_ui::kit::theme::player_color(owner),
                    owner_name: player_name(knobs, owner),
                    owner: Some(owner as u8),
                    hit_points: Some((
                        wave(index as f64 * 1.3, t, 0.05, full_health as f64).max(1),
                        full_health,
                    )),
                    shields: (!building && index % 3 == 0)
                        .then(|| (wave(index as f64 * 2.2 + 1.0, t, 0.04, 80.0), 80)),
                    energy: (!building && index % 2 == 0)
                        .then(|| (wave(index as f64 * 1.7 + 2.0, t, 0.03, 200.0), 200)),
                    kills: (!building).then(|| (t / 31.0) as u32 + index as u32 * 2),
                    status: status_line(knobs).filter(|_| count == 1),
                    hallucination: spells(knobs, index).hallucination,
                    parasited: spells(knobs, index).parasited,
                    blind: spells(knobs, index).blind,
                    building,
                    resources: None,
                    stacked: None,
                    production: None,
                    cargo: Vec::new(),
                    // Index 0 is dealt shields, so a lone unit carries the shields chip as well.
                    upgrades: if count == 1 && !building {
                        unit_upgrades(knobs.race(owner), index % 3 == 0)
                    } else {
                        Vec::new()
                    },
                    research: if count == 1 && !building {
                        lone_unit_research(knobs.race(owner))
                    } else {
                        Vec::new()
                    },
                }
            })
            .collect(),
    }
}

/// The unit a selection of one is, for each race: one its owner has researched as much for as any
/// unit gets, so the row under it is as full as a game ever fills it.
fn lone_unit(race: RaceView) -> u16 {
    match race {
        RaceView::Zerg => 38,
        RaceView::Terran => SCIENCE_VESSEL,
        RaceView::Protoss | RaceView::Random => 71,
    }
}

const SCIENCE_VESSEL: u16 = 9;

/// What the lone unit of `race` has had researched for it: the frame its icon would be drawn from
/// and the name the game's English stat_txt gives it. The frames are stand-ins, as the upgrades'
/// are.
fn lone_unit_research(race: RaceView) -> Vec<UnitResearchView> {
    let research: &[(u16, &str)] = match race {
        RaceView::Zerg => &[
            (0x10b, "Burrowing"),
            (0x13a, "Lurker Aspect"),
            (0x119, "Muscular Augments"),
            (0x11a, "Grooved Spines"),
        ],
        RaceView::Terran => &[
            (0x0f6, "EMP Shockwave"),
            (0x0f9, "Irradiate"),
            (0x10f, "Titan Reactor"),
        ],
        RaceView::Protoss | RaceView::Random => &[
            (0x108, "Recall"),
            (0x109, "Stasis Field"),
            (0x128, "Khaydarin Core"),
        ],
    };
    research
        .iter()
        .map(|&(frame, name)| UnitResearchView {
            icon: unit_icon(frame),
            name: Some(name.to_string()),
        })
        .collect()
}

/// One upgrade of the fake game's: the frame its icon would be drawn from, the level it has
/// reached, and the name the game's English stat_txt gives it.
type Upgrade = (u16, u8, &'static str);

/// What a lone unit of each race fights with: its armor, its weapons, and the weapon those improve
/// with what one hit of it deals and how many hits an attack is. The icon frames are stand-ins,
/// since nothing here has the game's atlas to draw them from.
struct RaceUpgrades {
    armor: (Upgrade, u32),
    weapons: (Upgrade, &'static str, u32, u32),
}

const ZERG_UPGRADES: RaceUpgrades = RaceUpgrades {
    armor: ((0x11c, 2, "Zerg Carapace"), 0),
    weapons: ((0x121, 1, "Zerg Melee Attacks"), "Spines", 5, 1),
};
const TERRAN_UPGRADES: RaceUpgrades = RaceUpgrades {
    armor: ((0x118, 1, "Terran Infantry Armor"), 0),
    weapons: ((0x11f, 1, "Terran Infantry Weapons"), "Gauss Rifle", 6, 1),
};
const PROTOSS_UPGRADES: RaceUpgrades = RaceUpgrades {
    armor: ((0x11d, 1, "Protoss Ground Armor"), 1),
    weapons: ((0x125, 2, "Protoss Ground Weapons"), "Psi Blades", 8, 2),
};

/// The plasma shields every unit with shields is dealt, which nobody has started on.
const PLASMA_SHIELDS: Upgrade = (0x12a, 0, "Protoss Plasma Shields");

/// The upgrades a lone unit of `race` fights with, in the order the game DLL lists them: armor,
/// shields for a unit that has any, then weapons.
fn unit_upgrades(race: RaceView, shields: bool) -> Vec<UnitUpgradeView> {
    let upgrades = match race {
        RaceView::Zerg => ZERG_UPGRADES,
        RaceView::Terran => TERRAN_UPGRADES,
        RaceView::Protoss | RaceView::Random => PROTOSS_UPGRADES,
    };
    let view = |(frame, level, name): Upgrade, effect| UnitUpgradeView {
        icon: unit_icon(frame),
        level,
        name: Some(name.to_string()),
        effect,
    };
    let ((armor, base), (weapons, weapon, damage, hits)) = (upgrades.armor, upgrades.weapons);
    let mut views = vec![view(
        armor,
        UpgradeEffect::Armor {
            base,
            bonus: u32::from(armor.1),
        },
    )];
    if shields {
        views.push(view(PLASMA_SHIELDS, UpgradeEffect::Shields));
    }
    views.push(view(
        weapons,
        UpgradeEffect::Damage(vec![WeaponDamageView {
            name: Some(weapon.to_string()),
            base: damage,
            bonus: u32::from(weapons.1),
            hits,
        }]),
    ));
    views
}

/// The upgrades a building of `race` fights with, in the order the game DLL lists them: no armor,
/// since a building has none to upgrade, then shields where the race has any, then `weapons`, each
/// the weapon's name with what one hit of it deals.
fn building_upgrades(race: RaceView, weapons: &[(&'static str, u32)]) -> Vec<UnitUpgradeView> {
    let upgrades = match race {
        RaceView::Zerg => ZERG_UPGRADES,
        RaceView::Terran => TERRAN_UPGRADES,
        RaceView::Protoss | RaceView::Random => PROTOSS_UPGRADES,
    };
    let mut views = Vec::new();
    if has_shields(race) {
        let (frame, level, name) = PLASMA_SHIELDS;
        views.push(UnitUpgradeView {
            icon: unit_icon(frame),
            level,
            name: Some(name.to_string()),
            effect: UpgradeEffect::Shields,
        });
    }
    // Static defense takes none of the race's weapon upgrades: its weapons read level 0, under the
    // icon of the race's own weapon upgrade standing in for the weapon's.
    let ((frame, _, _), _, _, _) = upgrades.weapons;
    views.extend(weapons.iter().map(|&(name, damage)| UnitUpgradeView {
        icon: unit_icon(frame),
        level: 0,
        name: Some(name.to_string()),
        effect: UpgradeEffect::Damage(vec![WeaponDamageView {
            name: Some(name.to_string()),
            base: damage,
            bonus: 0,
            hits: 1,
        }]),
    }));
    views
}

/// A building of the first player's, part way through a unit with more of them queued behind it.
///
/// Shields only where the race has any, which is what proves the panel packs the rows a thing
/// actually has rather than leaving a gap where every other one's would be.
fn producing_building(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    let race = knobs.race(owner);
    let full_health = 1250;
    SelectedUnitView {
        icon: unit_icon(race_buildings(race)[0]),
        name: unit_name(race_buildings(race)[0]),
        owner_color: overlay_ui::kit::theme::player_color(owner),
        owner_name: player_name(knobs, owner),
        owner: Some(owner as u8),
        hit_points: Some((full_health - wave(0.0, t, 0.05, 300.0), full_health)),
        shields: has_shields(race).then(|| (wave(1.0, t, 0.04, 450.0), 450)),
        energy: None,
        kills: None,
        status: None,
        hallucination: false,
        parasited: false,
        blind: false,
        building: true,
        resources: None,
        stacked: None,
        production: Some(ProductionProgressView {
            icon: unit_icon(race_units(race)[0]),
            name: unit_name(race_units(race)[0]),
            progress: fraction(t * 0.09),
            queue: Some(
                race_units(race)
                    .iter()
                    .take(QUEUED_UNITS)
                    .map(|&index| unit_icon(index))
                    .collect(),
            ),
            subject: None,
        }),
        cargo: Vec::new(),
        // Dealt as the game DLL deals them, for the row under the queue to read out.
        research: Vec::new(),
        upgrades: building_upgrades(race, &[]),
    }
}

/// A production building of the first player's that is itself still going up, its hit points
/// climbing with it the way a building's do while it is built.
fn building_going_up(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    let race = knobs.race(owner);
    let building = race_buildings(race)[0];
    let progress = fraction(t * 0.05);
    let full_health = 1000;
    SelectedUnitView {
        icon: unit_icon(building),
        name: unit_name(building),
        owner_color: overlay_ui::kit::theme::player_color(owner),
        owner_name: player_name(knobs, owner),
        owner: Some(owner as u8),
        hit_points: Some((
            (full_health as f32 * (0.1 + 0.9 * progress)) as u32,
            full_health,
        )),
        shields: has_shields(race).then_some(((500.0 * progress) as u32, 500)),
        energy: None,
        kills: None,
        status: None,
        hallucination: false,
        parasited: false,
        blind: false,
        building: true,
        resources: None,
        stacked: None,
        production: Some(ProductionProgressView {
            icon: unit_icon(building),
            name: unit_name(building),
            progress,
            queue: None,
            subject: Some(SubjectProgress::Construction),
        }),
        cargo: Vec::new(),
        research: Vec::new(),
        upgrades: building_upgrades(race, &[]),
    }
}

/// An archon of the first player's that its two templar are still merging into. It is the archon
/// from the moment they meet, at its full shields, so its progress is its own.
fn summoning_archon(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    let ((armor, base), (weapons, _, _, _)) = (PROTOSS_UPGRADES.armor, PROTOSS_UPGRADES.weapons);
    let upgrade = |(frame, level, name): Upgrade, effect| UnitUpgradeView {
        icon: unit_icon(frame),
        level,
        name: Some(name.to_string()),
        effect,
    };
    SelectedUnitView {
        icon: unit_icon(PROTOSS_ARCHON),
        name: unit_name(PROTOSS_ARCHON),
        owner_color: overlay_ui::kit::theme::player_color(owner),
        owner_name: player_name(knobs, owner),
        owner: Some(owner as u8),
        hit_points: Some((10, 10)),
        shields: Some((350, 350)),
        energy: None,
        kills: Some(0),
        status: None,
        hallucination: false,
        parasited: false,
        blind: false,
        building: false,
        resources: None,
        stacked: None,
        production: Some(ProductionProgressView {
            icon: unit_icon(PROTOSS_ARCHON),
            name: unit_name(PROTOSS_ARCHON),
            progress: fraction(t * 0.08),
            queue: None,
            subject: Some(SubjectProgress::Summoning),
        }),
        cargo: Vec::new(),
        research: Vec::new(),
        upgrades: vec![
            upgrade(
                armor,
                UpgradeEffect::Armor {
                    base,
                    bonus: u32::from(armor.1),
                },
            ),
            upgrade(PLASMA_SHIELDS, UpgradeEffect::Shields),
            upgrade(
                weapons,
                UpgradeEffect::Damage(vec![WeaponDamageView {
                    name: Some("Psi Assault".to_string()),
                    base: 30,
                    bonus: 3 * u32::from(weapons.1),
                    hits: 1,
                }]),
            ),
        ],
    }
}

/// A carrier of the first player's building an interceptor in its hangar with two more queued
/// behind it, dealt what the game DLL deals a carrier: armor, shields, its interceptors' count with
/// their damage, and Carrier Capacity researched.
fn carrier_building_interceptors(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    let upgrade = |(frame, level, name): Upgrade, effect| UnitUpgradeView {
        icon: unit_icon(frame),
        level,
        name: Some(name.to_string()),
        effect,
    };
    SelectedUnitView {
        icon: unit_icon(PROTOSS_CARRIER),
        name: unit_name(PROTOSS_CARRIER),
        owner_color: overlay_ui::kit::theme::player_color(owner),
        owner_name: player_name(knobs, owner),
        owner: Some(owner as u8),
        hit_points: Some((300 - wave(0.0, t, 0.05, 120.0), 300)),
        shields: Some((wave(1.0, t, 0.04, 150.0), 150)),
        energy: None,
        kills: Some(7 + (t / 31.0) as u32),
        status: None,
        hallucination: false,
        parasited: false,
        blind: false,
        building: false,
        resources: None,
        stacked: None,
        production: Some(ProductionProgressView {
            icon: unit_icon(PROTOSS_INTERCEPTOR),
            name: unit_name(PROTOSS_INTERCEPTOR),
            progress: fraction(t * 0.09),
            queue: Some(vec![
                unit_icon(PROTOSS_INTERCEPTOR),
                unit_icon(PROTOSS_INTERCEPTOR),
            ]),
            subject: None,
        }),
        cargo: Vec::new(),
        research: vec![UnitResearchView {
            icon: unit_icon(0x10e),
            name: Some("Carrier Capacity".to_string()),
        }],
        upgrades: vec![
            upgrade(
                (0x11f, 1, "Protoss Air Armor"),
                UpgradeEffect::Armor { base: 4, bonus: 1 },
            ),
            upgrade(PLASMA_SHIELDS, UpgradeEffect::Shields),
            upgrade(
                (PROTOSS_INTERCEPTOR, 5, "Protoss Interceptor"),
                UpgradeEffect::Count {
                    damage: 6,
                    bonus: 1,
                },
            ),
        ],
    }
}

/// An egg of the first player's, part way through its morph into the race's second unit.
///
/// The egg is dealt the carapace the race's units are, at the level they have it: an egg is armored
/// by the same upgrade, and the console reads it out as the egg's own.
fn morphing_egg(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    let target = race_units(RaceView::Zerg)[2];
    let ((frame, level, name), _) = ZERG_UPGRADES.armor;
    SelectedUnitView {
        icon: unit_icon(ZERG_EGG),
        name: unit_name(ZERG_EGG),
        owner_color: overlay_ui::kit::theme::player_color(owner),
        owner_name: player_name(knobs, owner),
        owner: Some(owner as u8),
        hit_points: Some((200, 200)),
        shields: None,
        energy: None,
        // An egg a larva turned into has no kills to carry over.
        kills: None,
        status: None,
        hallucination: false,
        parasited: false,
        blind: false,
        building: false,
        resources: None,
        stacked: None,
        production: Some(ProductionProgressView {
            icon: unit_icon(target),
            name: unit_name(target),
            progress: fraction(t * 0.07),
            queue: None,
            subject: None,
        }),
        cargo: Vec::new(),
        research: Vec::new(),
        upgrades: vec![UnitUpgradeView {
            icon: unit_icon(frame),
            level,
            name: Some(name.to_string()),
            effect: UpgradeEffect::Armor {
                base: 10,
                bonus: u32::from(level),
            },
        }],
    }
}

/// A building of the first player's that defends with guns of its own, idle: for a race with
/// shields, the reading with every chip a building can have.
fn defense_building(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    let race = knobs.race(owner);
    let (id, full_health, weapons): (u16, u32, &[(&'static str, u32)]) = match race {
        RaceView::Zerg => (ZERG_DEFENSE, 300, &[("Subterranean Tentacle", 40)]),
        RaceView::Terran => (TERRAN_DEFENSE, 200, &[("Longbolt Missile", 20)]),
        RaceView::Protoss | RaceView::Random => (
            PROTOSS_DEFENSE,
            100,
            &[("STS Photon Cannon", 20), ("STS Photon Cannon", 20)],
        ),
    };
    SelectedUnitView {
        icon: unit_icon(id),
        name: unit_name(id),
        owner_color: overlay_ui::kit::theme::player_color(owner),
        owner_name: player_name(knobs, owner),
        owner: Some(owner as u8),
        hit_points: Some((
            full_health - wave(0.0, t, 0.05, full_health as f64 * 0.4),
            full_health,
        )),
        shields: has_shields(race).then(|| (wave(1.0, t, 0.04, 100.0), 100)),
        energy: None,
        kills: Some(12),
        status: None,
        hallucination: false,
        parasited: false,
        blind: false,
        building: true,
        resources: None,
        stacked: None,
        production: None,
        cargo: Vec::new(),
        research: Vec::new(),
        upgrades: building_upgrades(race, weapons),
    }
}

/// A mineral field being mined out, with two more stacked on it the way a fastest map stacks them.
fn stacked_minerals(t: f64) -> SelectedUnitView {
    SelectedUnitView {
        icon: unit_icon(MINERAL_FIELD),
        name: unit_name(MINERAL_FIELD),
        owner_color: overlay_ui::kit::theme::TEXT_DIM,
        owner_name: String::new(),
        owner: None,
        hit_points: None,
        shields: None,
        energy: None,
        kills: None,
        status: None,
        hallucination: false,
        parasited: false,
        blind: false,
        building: true,
        resources: Some(ResourcesLeftView {
            glyph: overlay_ui::kit::widgets::ResourceGlyph::Minerals,
            race: None,
            amount: 1500 - wave(0.0, t, 0.05, 1500.0).min(1500),
        }),
        stacked: Some(3),
        production: None,
        cargo: Vec::new(),
        research: Vec::new(),
        upgrades: Vec::new(),
    }
}

/// A transport of the first player's with an army inside it.
///
/// The carried units are dealt fixed fractions of their health rather than the moving ones the rest
/// of the fake game runs on, because what the row is here to prove is the tints: one of them is
/// whole, one is hurt, one is nearly dead, and the panel has to draw three different colors.
fn loaded_transport(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    const CARGO_HEALTH: [f32; CARGO_UNITS] = [1.0, 0.6, 0.25];

    let race = knobs.race(owner);
    let cargo = match race {
        RaceView::Zerg => ZERG_CARGO,
        RaceView::Terran => TERRAN_CARGO,
        RaceView::Protoss | RaceView::Random => PROTOSS_CARGO,
    };
    let shielded = has_shields(race);
    let mut upgrades = unit_upgrades(race, shielded);
    // Its armor and any shields: a transport has no weapon, which is what would come next.
    upgrades.truncate(if shielded { 2 } else { 1 });
    let full_health = 150;
    SelectedUnitView {
        icon: unit_icon(race_transport(race)),
        name: unit_name(race_transport(race)),
        owner_color: overlay_ui::kit::theme::player_color(owner),
        owner_name: player_name(knobs, owner),
        owner: Some(owner as u8),
        hit_points: Some((full_health - wave(0.0, t, 0.06, 60.0), full_health)),
        shields: has_shields(race).then(|| (wave(2.0, t, 0.05, 80.0), 80)),
        energy: None,
        // A transport kills nothing itself; its passengers keep their kills.
        kills: None,
        status: status_line(knobs),
        hallucination: false,
        parasited: false,
        blind: false,
        building: false,
        resources: None,
        stacked: None,
        production: None,
        cargo: CARGO_HEALTH
            .iter()
            .zip(cargo)
            .enumerate()
            .map(|(slot, (left, (unit, room)))| {
                let full_health = 80 + 20 * slot as u32;
                CarriedUnitView {
                    unit: SelectedUnitView {
                        icon: unit_icon(unit),
                        name: unit_name(unit),
                        owner_color: overlay_ui::kit::theme::player_color(owner),
                        owner_name: player_name(knobs, owner),
                        owner: Some(owner as u8),
                        hit_points: Some(((full_health as f32 * left) as u32, full_health)),
                        shields: shielded.then(|| ((60.0 * (1.0 - left)) as u32, 60)),
                        energy: None,
                        kills: Some(0),
                        status: None,
                        hallucination: spells(knobs, slot).hallucination,
                        parasited: spells(knobs, slot).parasited,
                        blind: spells(knobs, slot).blind,
                        building: false,
                        resources: None,
                        stacked: None,
                        production: None,
                        cargo: Vec::new(),
                        research: Vec::new(),
                        upgrades: Vec::new(),
                    },
                    room,
                }
            })
            .collect(),
        research: Vec::new(),
        upgrades,
    }
}

/// What a player of this race carries their army around in.
fn race_transport(race: RaceView) -> u16 {
    match race {
        RaceView::Zerg => ZERG_TRANSPORT,
        RaceView::Terran => TERRAN_TRANSPORT,
        RaceView::Protoss | RaceView::Random => PROTOSS_TRANSPORT,
    }
}

/// Whether this race's units and buildings carry shields, which is the row only one of the three
/// races has.
fn has_shields(race: RaceView) -> bool {
    matches!(race, RaceView::Protoss | RaceView::Random)
}

/// Where SC:R puts the minimap for a watcher: the square of the console's own minimap, in the
/// screen's bottom-left corner, which the console scales with the screen's height.
pub fn minimap_square(screen: Rect) -> Rect {
    overlay_ui::observer::minimap_reserve(screen)
}

/// Paints something where the game's minimap would be, under the overlay, so the frame the overlay
/// draws around it is judged against a square that is there: dark ground with a few patches of
/// terrain and the screen box, which is the shape a minimap reads as at a glance.
pub fn paint_minimap_stand_in(ctx: &egui::Context, square: Rect) {
    let painter = ctx.layer_painter(egui::LayerId::new(
        egui::Order::Background,
        egui::Id::new("minimap_stand_in"),
    ));
    painter.rect_filled(square, 0.0, Color32::from_rgb(0x0c, 0x10, 0x0e));
    let unit = square.width() / 12.0;
    for (x, y, w, h) in [
        (1.0, 1.0, 3.0, 2.0),
        (7.5, 1.5, 3.0, 3.0),
        (4.5, 5.0, 3.0, 2.5),
        (1.5, 8.5, 3.5, 2.5),
        (8.0, 8.0, 2.5, 3.0),
    ] {
        painter.rect_filled(
            Rect::from_min_size(
                square.min + vec2(x * unit, y * unit),
                vec2(w * unit, h * unit),
            ),
            2.0,
            Color32::from_rgb(0x2a, 0x33, 0x27),
        );
    }
    painter.rect_stroke(
        Rect::from_min_size(
            square.min + vec2(4.0 * unit, 3.5 * unit),
            vec2(3.0 * unit, 2.0 * unit),
        ),
        0.0,
        egui::Stroke::new(1.0, Color32::WHITE),
        egui::StrokeKind::Inside,
    );
}

/// A tile's icon. Nothing here has the game's own icon atlas, so every tile draws its number: these
/// panels are being judged on their layout, and a tile that pretended to an icon it does not have
/// would be judging the wrong thing.
fn unit_icon(index: u16) -> ProductionIcon {
    ProductionIcon {
        texture: None,
        index,
        size: None,
        margin: 0.0,
        wireframe: None,
    }
}

/// A number that rises and falls over `scale`, so a panel is judged against values that move the
/// way a game's do rather than against one frozen sample.
fn wave(phase: f64, t: f64, rate: f64, scale: f64) -> u32 {
    let cycle = ((t * rate + phase).sin() * 0.5 + 0.5).clamp(0.0, 1.0);
    (cycle * scale) as u32
}

/// The fractional part of a count, which is how far along something repeating is.
fn fraction(value: f64) -> f32 {
    (value - value.floor()) as f32
}

/// How much of the overlay a preset puts on screen at once.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Screen {
    /// The game and as little else as possible: the matchup bar, the minimap and the plate, with
    /// nothing selected for the selection panel to read out.
    Minimal,
    /// A caster's working set: the minimal screen with the economy, production and control groups
    /// panels added, and a unit selected.
    Standard,
    /// Every panel the overlay has.
    Analyst,
    /// The analyst's screen with the upper stats wings and the dock hidden, so the panels under
    /// the wings are drawn where the wings would have been, and the right-hand ones against the
    /// edge the dock has left.
    ReflowWings,
    /// The analyst's screen with the production panel hidden and nothing selected, so control groups
    /// stand alone in the column and the selection panel's end of the bottom edge is empty.
    ReflowStack,
    /// The analyst's screen watched from an observer slot in a live game, which has no playback
    /// controls, so the dock stands against the selection panel.
    Live,
    /// The analyst's screen in a replay with the playback controls put away, which leaves the dock
    /// the selection panel to stand against as a live game does.
    NoPlate,
    /// The no-plate screen with nothing selected either, which leaves the dock nothing to stand on,
    /// so it floats on its own.
    Floating,
}

impl Screen {
    /// Moves `prefs` to this screen's set of surfaces, leaving the dock where the watcher put it
    /// unless the screen is about the dock being gone.
    fn apply(self, prefs: &mut PanelPrefs) {
        // Everything a minimal screen gives up, and the part of it a standard one keeps.
        let analysis = self != Screen::Minimal;
        let deep = analysis && self != Screen::Standard;
        prefs.matchup = true;
        prefs.minimap = true;
        prefs.playback_controls = true;
        prefs.map_control = deep;
        prefs.economy = analysis;
        prefs.military = deep;
        prefs.graphs = deep;
        prefs.timeline = deep;
        prefs.production = analysis;
        prefs.control_groups = analysis;
        // Each reflow screen is the analyst's with a hole in it, which is what the panels around
        // the hole are meant to close up into.
        match self {
            Screen::ReflowWings => {
                prefs.economy = false;
                prefs.military = false;
                prefs.dock = false;
            }
            Screen::ReflowStack => prefs.production = false,
            Screen::NoPlate | Screen::Floating => prefs.playback_controls = false,
            _ => {}
        }
    }

    /// What a render of this screen is filed under.
    fn slug(self) -> &'static str {
        match self {
            Screen::Minimal => "minimal",
            Screen::Standard => "standard",
            Screen::Analyst => "analyst",
            // The two reflow screens are takes on one another, so they are filed as a pair rather
            // than each named after the panels it happens to hide.
            Screen::ReflowWings => "reflow-a",
            Screen::ReflowStack => "reflow-b",
            Screen::Live => "live",
            Screen::NoPlate => "no-plate",
            Screen::Floating => "floating",
        }
    }
}

/// Which of the selection panel's own readings a preset puts the fake game into.
///
/// The panel draws a different layout for each of them, and the readings a game only reaches by
/// clicking the right thing are the ones an offline render would otherwise never cover.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Showcase {
    /// Whatever the scenario's knobs already ask for, which is the single unit they default to.
    Knobs,
    /// A building part way through making a unit, with more of them queued behind it.
    Producing,
    /// A transport with an army inside it.
    Loaded,
    /// A building that is itself still going up.
    Constructing,
    /// An egg part way through its morph.
    Morphing,
    /// An archon its templar are still merging into.
    Summoning,
    /// A carrier building interceptors in its hangar.
    Fighters,
    /// A building with guns of its own, with nothing on the way.
    Defense,
    /// A mineral field with others stacked on it.
    Resource,
    /// The single unit the knobs default to with a status line, owned by a player with the longest
    /// name the game allows, which is what proves the name gives way to the status.
    Status,
    /// A full selection with lasting spells on some of its units and hallucinations among them.
    Spells,
    /// The single unit the knobs default to, with the list of players under the minimap's vision
    /// button open.
    VisionPicker,
}

/// Where a preset rests the pointer, for the readings the overlay only gives while it is hovered.
///
/// An offline render has no pointer of its own, so a screen whose whole point is what the pointer
/// is over has to say where it is. The points are the design's own 1920x1080 ones, which is the
/// space every render size is laid out in.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Hover {
    /// Nowhere: every screen that is only being read.
    None,
    /// Over the graphs plot, where the crosshair and its card are.
    Graphs,
    /// Over the matchup row's keycap on the collapsed dock.
    DockMatchup,
    /// Over one of the timeline's rows, which in a replay says what clicking it does.
    TimelineRow,
    /// Over one of the markers ticked along the replay plate's track.
    TrackMarker,
    /// Over the replay plate's +1m chip, whose card names a chord of two keys.
    JumpChip,
    /// Over the minimap header's vision button, whose card names the key that opens its list.
    MinimapVision,
    /// Over the weapon upgrade of the unit the selection panel reads out, which names it, its
    /// level and the damage it comes to.
    UpgradeChip,
}

impl Hover {
    /// Where the pointer rests: on the control the preset is about, wherever this screen put the
    /// surface it is on.
    fn target(self) -> Option<PointerTarget> {
        use overlay_ui::shell::Panel;

        let on = |area: egui::Id, corner: egui::Align2, x: f32, y: f32| PointerTarget {
            area,
            corner,
            offset: vec2(x, y),
        };
        let plate = egui::Id::new("sb_playback_controls");
        match self {
            Hover::None => None,
            // Over the plot, low enough to be on it however short this screen draws it.
            Hover::Graphs => Some(on(
                overlay_ui::observer::wing_id(Panel::Graphs),
                egui::Align2::LEFT_BOTTOM,
                130.0,
                -50.0,
            )),
            // The matchup's keycap, the strip's second.
            Hover::DockMatchup => Some(on(
                egui::Id::new("sb_obs_dock"),
                egui::Align2::LEFT_CENTER,
                63.0,
                0.0,
            )),
            // The feed's second row, which the fewest rows it is drawn with include.
            Hover::TimelineRow => Some(on(
                overlay_ui::observer::wing_id(Panel::Timeline),
                egui::Align2::LEFT_TOP,
                234.0,
                80.0,
            )),
            // A tick on the plate's track well clear of the playhead, so the card is not read
            // against its glow.
            Hover::TrackMarker => Some(on(plate, egui::Align2::LEFT_BOTTOM, 60.0, -68.0)),
            Hover::JumpChip => Some(on(plate, egui::Align2::LEFT_BOTTOM, 250.0, -24.0)),
            Hover::MinimapVision => Some(on(
                egui::Id::new("sb_minimap_frame"),
                egui::Align2::LEFT_TOP,
                24.0,
                14.0,
            )),
            // The lone unit's weapon upgrade: the third chip, after its armor and its shields.
            Hover::UpgradeChip => Some(on(
                egui::Id::new("sb_selection_panel"),
                egui::Align2::LEFT_BOTTOM,
                250.0,
                -32.0,
            )),
        }
    }

    /// What a render of this pointer is filed under.
    fn slug(self) -> &'static str {
        match self {
            Hover::None => "",
            Hover::Graphs => "graph-hover",
            Hover::DockMatchup => "dock-hover",
            Hover::TimelineRow => "timeline-hover",
            Hover::TrackMarker => "marker-hover",
            Hover::JumpChip => "jump-chip-hover",
            Hover::MinimapVision => "minimap-vision-hover",
            Hover::UpgradeChip => "upgrade-hover",
        }
    }
}

/// Which series, if any, a preset's game is one of.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Series {
    /// None: a game on its own.
    None,
    /// A titled best of three going into its second game, one side a game up.
    Running,
    /// The longest a series line gets: a best of ninety-nine at twelve games to eleven going into
    /// its twenty-fourth, under the longest title a lobby allows, with every player carrying the
    /// longest name the game allows.
    Stretched,
    /// A titled play-all series of five going into its third game, level at one game each.
    PlayAll,
    /// A titled best of two going into its second game, one side a game up.
    Even,
    /// A titled series with no set length going into its third game, level at one game each.
    OpenEnded,
    /// The running best of three with no title, which leaves the tab under the plate only what the
    /// casters set.
    Untitled,
}

impl Series {
    /// What a render of this series is filed under.
    fn slug(self) -> &'static str {
        match self {
            Series::None => "",
            Series::Running => "series",
            Series::Stretched => "series-stress",
            Series::Untitled => "series-untitled",
            Series::PlayAll => "series-play-all",
            Series::Even => "series-even",
            Series::OpenEnded => "series-open-ended",
        }
    }
}

/// How a preset's watcher has the top of the screen: the matchup's style, and whether the series
/// panel is on.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Top {
    /// The bar across the top, carrying the series.
    Bar,
    /// The compact scoreboard in the corner the shell starts on, with the series on its plate.
    Compact,
    /// The matchup turned off from the compact scoreboard, leaving the series its plate.
    Off,
    /// The bar put away with its key, leaving the series its plate.
    BarPutAway,
    /// The bar with the series panel put away, which leaves it the bar of a game with no series.
    BarWithoutSeries,
    /// The compact scoreboard with the series panel put away, which leaves nothing at the top
    /// middle.
    CompactWithoutSeries,
}

impl Top {
    /// What a render of a series under this is filed under.
    fn slug(self) -> &'static str {
        match self {
            Top::Bar => "bar",
            Top::Compact => "compact",
            Top::Off => "off",
            Top::BarPutAway => "bar-put-away",
            Top::BarWithoutSeries => "bar-no-series",
            Top::CompactWithoutSeries => "compact-no-series",
        }
    }

    /// Puts the matchup and the series panel where this has them.
    fn apply(self, prefs: &mut PanelPrefs) {
        let (bar, matchup, series) = match self {
            Top::Bar => (true, true, true),
            Top::Compact => (false, true, true),
            Top::Off => (false, false, true),
            Top::BarPutAway => (true, false, true),
            Top::BarWithoutSeries => (true, true, false),
            Top::CompactWithoutSeries => (false, true, false),
        };
        prefs.set_matchup_style(if bar {
            MatchupStyle::Bar
        } else {
            MatchupStyle::Compact
        });
        if !matchup {
            prefs.set_matchup_style(MatchupStyle::Off);
        }
        prefs.series = series;
    }
}

/// What the caster overlay of a preset's series carries: its lines for the casters and its logo.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Caster {
    /// Nothing: the series alone.
    None,
    /// One short line.
    Line,
    /// Two short lines, which share a row of the bar's tab.
    Lines,
    /// Two lines as long as a lobby lets them be, which take a row each and run out of room.
    LongLines,
    /// A logo and no lines.
    Logo(SampleLogo),
    /// A logo and two lines of the given length.
    Full { logo: SampleLogo, long: bool },
}

impl Caster {
    /// The casters' setups each shape of series game is rendered with, past the series alone: the
    /// lines alone, the logo alone, and both, with the stress series where its long title is what
    /// the rows have to share the tab with.
    const RENDERED: [(Series, Caster); 10] = [
        (Series::Running, Caster::Line),
        (Series::Running, Caster::Lines),
        (Series::Untitled, Caster::Lines),
        (Series::Untitled, Caster::Logo(SampleLogo::Square)),
        (Series::Running, Caster::LongLines),
        (Series::Stretched, Caster::LongLines),
        (Series::Running, Caster::Logo(SampleLogo::Square)),
        (Series::Running, Caster::Logo(SampleLogo::Wide)),
        (
            Series::Running,
            Caster::Full {
                logo: SampleLogo::Square,
                long: false,
            },
        ),
        (
            Series::Stretched,
            Caster::Full {
                logo: SampleLogo::Wide,
                long: true,
            },
        ),
    ];

    /// What a render with this setup is filed under.
    fn slug(self) -> &'static str {
        match self {
            Caster::None => "",
            Caster::Line => "caster-line",
            Caster::Lines => "caster-lines",
            Caster::LongLines => "caster-long-lines",
            Caster::Logo(SampleLogo::Wide) => "caster-logo-wide",
            Caster::Logo(_) => "caster-logo-square",
            Caster::Full { long: true, .. } => "caster-full-long",
            Caster::Full { .. } => "caster-full",
        }
    }

    /// Sets the knobs' lines and logo to this setup.
    fn apply(self, knobs: &mut Knobs) {
        let (lines, logo): (&[&str], SampleLogo) = match self {
            Caster::None => (&[], SampleLogo::None),
            Caster::Line => (&SHORT_LINES[..1], SampleLogo::None),
            Caster::Lines => (&SHORT_LINES, SampleLogo::None),
            Caster::LongLines => (&LONG_LINES, SampleLogo::None),
            Caster::Logo(logo) => (&[], logo),
            Caster::Full { logo, long } => (if long { &LONG_LINES } else { &SHORT_LINES }, logo),
        };
        let line = |index: usize| {
            lines
                .get(index)
                .map_or(String::new(), |line| line.to_string())
        };
        knobs.series_line1 = line(0);
        knobs.series_line2 = line(1);
        knobs.series_logo = logo;
    }
}

/// What a preset's series names: its sides, and its players in place of their account names.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Names {
    /// Nothing: the sides are numbered and the players keep their account names.
    None,
    /// Both sides, and the players by the sample display names.
    Named,
    /// Both sides and every player, by names as long as a lobby lets them be.
    Long,
    /// The side listed first alone, and the players by the sample display names.
    FirstSide,
    /// The other side alone, and the players by the sample display names.
    SecondSide,
}

impl Names {
    /// The names each shape of series game is rendered with, and the series and caster overlay
    /// they share the matchup with: both sides named, with the caster's lines and logo beside them
    /// and without; names as long as a lobby allows under the longest title, with the longest
    /// lines and the wide logo and without; and each side named alone.
    const RENDERED: [(Series, Names, Caster); 6] = [
        (Series::Running, Names::Named, Caster::None),
        (
            Series::Running,
            Names::Named,
            Caster::Full {
                logo: SampleLogo::Square,
                long: false,
            },
        ),
        (Series::Stretched, Names::Long, Caster::None),
        (
            Series::Stretched,
            Names::Long,
            Caster::Full {
                logo: SampleLogo::Wide,
                long: true,
            },
        ),
        (Series::Running, Names::FirstSide, Caster::None),
        (Series::Running, Names::SecondSide, Caster::None),
    ];

    /// What a render with these names is filed under.
    fn slug(self) -> &'static str {
        match self {
            Names::None => "",
            Names::Named => "named",
            Names::Long => "named-long",
            Names::FirstSide => "named-first",
            Names::SecondSide => "named-second",
        }
    }

    /// Sets the knobs' side names and display names to these.
    fn apply(self, knobs: &mut Knobs) {
        let (sides, display_names) = match self {
            Names::None => (["", ""], DisplayNames::Off),
            Names::Named => (SIDE_NAMES, DisplayNames::Sample),
            Names::Long => (LONG_SIDE_NAMES, DisplayNames::Longest),
            Names::FirstSide => ([SIDE_NAMES[0], ""], DisplayNames::Sample),
            Names::SecondSide => (["", SIDE_NAMES[1]], DisplayNames::Sample),
        };
        knobs.series_side_names = sides.map(str::to_string);
        knobs.display_names = display_names;
    }
}

/// A one-click state of the observer panels: one shape of game, one set of surfaces.
#[derive(Clone, Copy)]
pub struct Preset {
    /// How many players the game has, which together with the size of a side is what decides
    /// whether it is read from the bar's two halves, its stacked ones, or the corner cards.
    pub players: usize,
    /// How many players a side holds, one being a free-for-all.
    pub team_size: usize,
    pub panels: Screen,
    pub showcase: Showcase,
    pub hover: Hover,
    pub series: Series,
    /// What the series' caster overlay carries.
    pub caster: Caster,
    /// How the watcher has the top of the screen.
    pub top: Top,
    /// What the series names.
    pub names: Names,
}

impl Preset {
    /// One shape of game on one set of surfaces, with the selection the knobs' own.
    pub const fn game(players: usize, team_size: usize, panels: Screen) -> Preset {
        Preset {
            players,
            team_size,
            panels,
            showcase: Showcase::Knobs,
            hover: Hover::None,
            series: Series::None,
            top: Top::Compact,
            caster: Caster::None,
            names: Names::None,
        }
    }

    /// A duel on the analyst's screen, there to put the selection panel into one of its readings.
    pub const fn selection_showcase(showcase: Showcase) -> Preset {
        Preset {
            players: 2,
            team_size: 1,
            panels: Screen::Analyst,
            showcase,
            hover: Hover::None,
            series: Series::None,
            top: Top::Compact,
            caster: Caster::None,
            names: Names::None,
        }
    }

    /// A duel on the analyst's screen with the pointer resting on something, there to show what the
    /// overlay only says while it is being pointed at.
    pub const fn hover_showcase(hover: Hover) -> Preset {
        Preset {
            players: 2,
            team_size: 1,
            panels: Screen::Analyst,
            showcase: Showcase::Knobs,
            hover,
            series: Series::None,
            top: Top::Compact,
            caster: Caster::None,
            names: Names::None,
        }
    }

    /// The vision menu over a team game, including the entire-map setting.
    pub const fn vision_picker() -> Preset {
        Preset {
            players: 4,
            team_size: 2,
            panels: Screen::Analyst,
            showcase: Showcase::VisionPicker,
            hover: Hover::None,
            series: Series::None,
            top: Top::Compact,
            caster: Caster::None,
            names: Names::None,
        }
    }

    /// A game of `players` at `team_size` a side that is one of `series`, watched from an observer
    /// slot with the analyst's screen up, so the series is seen beside every surface it shares the
    /// top of the screen with, under `top`.
    pub const fn series(players: usize, team_size: usize, series: Series, top: Top) -> Preset {
        Preset::caster(players, team_size, series, Caster::None, top)
    }

    /// A series game as [`series`](Self::series) has it, with `caster` on its caster overlay.
    pub const fn caster(
        players: usize,
        team_size: usize,
        series: Series,
        caster: Caster,
        top: Top,
    ) -> Preset {
        Preset::named(players, team_size, series, Names::None, caster, top)
    }

    /// A series game as [`caster`](Self::caster) has it, naming `names`.
    pub const fn named(
        players: usize,
        team_size: usize,
        series: Series,
        names: Names,
        caster: Caster,
        top: Top,
    ) -> Preset {
        Preset {
            players,
            team_size,
            panels: Screen::Live,
            showcase: Showcase::Knobs,
            hover: Hover::None,
            series,
            caster,
            top,
            names,
        }
    }

    /// The series games rendered with named sides and players: each setup in [`Names::RENDERED`] on
    /// the bar and on the plate the compact scoreboard leaves the series, for one, two, three and
    /// four a side.
    pub fn named_presets() -> impl Iterator<Item = Preset> {
        const SHAPES: [(usize, usize, Top); 8] = [
            (2, 1, Top::Bar),
            (2, 1, Top::Compact),
            (4, 2, Top::Bar),
            (4, 2, Top::Compact),
            (6, 3, Top::Bar),
            (6, 3, Top::Compact),
            (8, 4, Top::Bar),
            (8, 4, Top::Compact),
        ];
        Names::RENDERED
            .into_iter()
            .flat_map(|(series, names, caster)| {
                SHAPES.map(|(players, team_size, top)| {
                    Preset::named(players, team_size, series, names, caster, top)
                })
            })
    }

    /// The series games rendered with something on their caster overlay: each setup in
    /// [`Caster::RENDERED`] on the bar and on the plate the compact scoreboard leaves the series,
    /// for one, two and three a side.
    pub fn caster_presets() -> impl Iterator<Item = Preset> {
        const SHAPES: [(usize, usize, Top); 6] = [
            (2, 1, Top::Bar),
            (2, 1, Top::Compact),
            (4, 2, Top::Bar),
            (4, 2, Top::Compact),
            (6, 3, Top::Bar),
            (6, 3, Top::Compact),
        ];
        Caster::RENDERED.into_iter().flat_map(|(series, caster)| {
            SHAPES.map(|(players, team_size, top)| {
                Preset::caster(players, team_size, series, caster, top)
            })
        })
    }

    pub const ALL: [Preset; 68] = [
        Preset::game(2, 1, Screen::Minimal),
        Preset::game(2, 1, Screen::Standard),
        Preset::game(2, 1, Screen::Analyst),
        // The reflow screens are dealt to the duel alone, which is the shape with the room to read
        // the move each of them is about off.
        Preset::game(2, 1, Screen::ReflowWings),
        Preset::game(2, 1, Screen::ReflowStack),
        // The dock without the playback controls under it: in the two games that leave it the
        // selection panel to stand against, and with nothing selected for it to stand against.
        Preset::game(2, 1, Screen::Live),
        Preset::game(2, 1, Screen::NoPlate),
        Preset::game(2, 1, Screen::Floating),
        // An odd number of players, which is what leaves the stacked bar a slot short, and the
        // same three with nobody allied, which is what leaves its halves standing for no side.
        Preset::game(3, 2, Screen::Standard),
        Preset::game(3, 1, Screen::Standard),
        Preset::game(4, 2, Screen::Minimal),
        Preset::game(4, 2, Screen::Standard),
        Preset::game(4, 2, Screen::Analyst),
        Preset::game(6, 3, Screen::Minimal),
        Preset::game(6, 3, Screen::Standard),
        Preset::game(6, 3, Screen::Analyst),
        // Two sides a player apart, which the production panel splits into a column for each side
        // rather than into two even ones.
        Preset::game(7, 4, Screen::Analyst),
        // A free-for-all and a game of four sides: both are read from cards the game names no side
        // for, which is what the unlabeled card is drawn for.
        Preset::game(6, 1, Screen::Analyst),
        Preset::game(8, 2, Screen::Analyst),
        Preset::game(8, 4, Screen::Minimal),
        Preset::game(8, 4, Screen::Standard),
        Preset::game(8, 4, Screen::Analyst),
        Preset::selection_showcase(Showcase::Producing),
        Preset::selection_showcase(Showcase::Loaded),
        Preset::selection_showcase(Showcase::Constructing),
        Preset::selection_showcase(Showcase::Morphing),
        Preset::selection_showcase(Showcase::Summoning),
        Preset::selection_showcase(Showcase::Fighters),
        Preset::selection_showcase(Showcase::Defense),
        Preset::selection_showcase(Showcase::Resource),
        Preset::selection_showcase(Showcase::Status),
        Preset::selection_showcase(Showcase::Spells),
        // The vision list is shown over a team game, which is the one with a list worth reading.
        Preset::vision_picker(),
        Preset::hover_showcase(Hover::Graphs),
        Preset::hover_showcase(Hover::DockMatchup),
        Preset::hover_showcase(Hover::TimelineRow),
        Preset::hover_showcase(Hover::TrackMarker),
        Preset::hover_showcase(Hover::JumpChip),
        Preset::hover_showcase(Hover::MinimapVision),
        Preset::hover_showcase(Hover::UpgradeChip),
        // A series on the bar and on its plate beside the compact scoreboard, for each shape the
        // bar takes: halves of one, stacked halves, and the clock alone between the corner cards,
        // at three and four a side.
        Preset::series(2, 1, Series::Running, Top::Bar),
        Preset::series(2, 1, Series::Running, Top::Compact),
        Preset::series(4, 2, Series::Running, Top::Bar),
        Preset::series(4, 2, Series::Running, Top::Compact),
        Preset::series(6, 3, Series::Running, Top::Bar),
        Preset::series(6, 3, Series::Running, Top::Compact),
        Preset::series(8, 4, Series::Running, Top::Bar),
        Preset::series(8, 4, Series::Running, Top::Compact),
        Preset::series(2, 1, Series::Stretched, Top::Bar),
        Preset::series(2, 1, Series::Stretched, Top::Compact),
        Preset::series(4, 2, Series::Stretched, Top::Bar),
        Preset::series(4, 2, Series::Stretched, Top::Compact),
        Preset::series(6, 3, Series::Stretched, Top::Compact),
        Preset::series(8, 4, Series::Stretched, Top::Bar),
        Preset::series(8, 4, Series::Stretched, Top::Compact),
        // The plate wherever the bar is not up, and the top of the screen with the series panel
        // put away under either form.
        Preset::series(2, 1, Series::Running, Top::Off),
        Preset::series(4, 2, Series::Running, Top::Off),
        Preset::series(2, 1, Series::Running, Top::BarPutAway),
        Preset::series(2, 1, Series::Running, Top::BarWithoutSeries),
        Preset::series(6, 3, Series::Running, Top::BarWithoutSeries),
        Preset::series(2, 1, Series::Running, Top::CompactWithoutSeries),
        // A series with nothing for the tab under its plate, which hangs none.
        Preset::series(2, 1, Series::Untitled, Top::Compact),
        // A play-all series, an even best-of and an open-ended series, each on the bar and on its
        // plate.
        Preset::series(2, 1, Series::PlayAll, Top::Bar),
        Preset::series(2, 1, Series::PlayAll, Top::Compact),
        Preset::series(2, 1, Series::Even, Top::Bar),
        Preset::series(2, 1, Series::Even, Top::Compact),
        Preset::series(2, 1, Series::OpenEnded, Top::Bar),
        Preset::series(2, 1, Series::OpenEnded, Top::Compact),
    ];

    /// What a render of this preset is filed under: the shape of its game, then its screen.
    pub fn label(self) -> String {
        match self.showcase {
            Showcase::Producing => return "1v1-selection-building".to_string(),
            Showcase::Loaded => return "1v1-selection-cargo".to_string(),
            Showcase::Constructing => return "1v1-selection-constructing".to_string(),
            Showcase::Morphing => return "1v1-selection-morphing".to_string(),
            Showcase::Summoning => return "1v1-selection-summoning".to_string(),
            Showcase::Fighters => return "1v1-selection-fighters".to_string(),
            Showcase::Defense => return "1v1-selection-defense".to_string(),
            Showcase::Resource => return "1v1-selection-resource".to_string(),
            Showcase::Status => return "1v1-selection-status".to_string(),
            Showcase::Spells => return "1v1-selection-spells".to_string(),
            Showcase::VisionPicker => return format!("{}-vision-picker", self.shape()),
            Showcase::Knobs => {}
        }
        if self.hover != Hover::None {
            return format!("{}-{}", self.shape(), self.hover.slug());
        }
        if self.series != Series::None {
            let form = self.top.slug();
            let shape = self.shape();
            let parts = [
                shape.as_str(),
                self.series.slug(),
                self.names.slug(),
                self.caster.slug(),
                form,
            ];
            return parts
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join("-");
        }
        format!("{}-{}", self.shape(), self.panels.slug())
    }

    /// What this preset's game is called. Two players are a duel however the game has them lined
    /// up; a game where everyone is their own side is named after how many of them there are; two
    /// even sides after the size of one, and more even sides than that after how many there are.
    /// Anything left over is named after its players alone, having no shape a name would fit.
    fn shape(self) -> String {
        if self.players == 2 {
            return "1v1".to_string();
        }
        if self.team_size == 1 {
            return format!("{}ffa", self.players);
        }
        if !self.players.is_multiple_of(self.team_size) {
            return format!("{}p", self.players);
        }
        match self.players / self.team_size {
            2 => format!("{}v{}", self.team_size, self.team_size),
            teams => format!("{teams}teams"),
        }
    }

    /// Presets the fake game, the panel set, and the vantage point the panels are watched from.
    pub fn apply(self, knobs: &mut AllKnobs) {
        knobs.host.mode = match self.panels {
            Screen::Live => overlay_ui::shell::Mode::Observing,
            _ => overlay_ui::shell::Mode::Replay,
        };
        self.panels.apply(&mut knobs.host.panels);
        self.top.apply(&mut knobs.host.panels);
        // The dock's two forms are both worth looking at, and the screen that asks for everything
        // is the one whose watcher wants the table spelled out, on the plate, beside the selection
        // panel and floating alike. A screen about what the pointer is over takes the keycaps instead,
        // since that is the form with anything left to say.
        knobs.host.panels.dock_expanded = matches!(
            self.panels,
            Screen::Analyst | Screen::NoPlate | Screen::Floating
        ) && self.hover == Hover::None;
        knobs.host.pointer_on = self.hover.target();
        knobs.observer = Knobs {
            players: self.players,
            team_size: self.team_size,
            selection_building: self.showcase == Showcase::Producing,
            selection_cargo: self.showcase == Showcase::Loaded,
            selection_constructing: self.showcase == Showcase::Constructing,
            selection_morphing: self.showcase == Showcase::Morphing,
            selection_summoning: self.showcase == Showcase::Summoning,
            selection_fighters: self.showcase == Showcase::Fighters,
            selection_defense: self.showcase == Showcase::Defense,
            selection_resource: self.showcase == Showcase::Resource,
            selection_status: self.showcase == Showcase::Status,
            long_names: self.showcase == Showcase::Status,
            selection_spells: self.showcase == Showcase::Spells,
            selection: if self.showcase == Showcase::Spells {
                SelectionView::MAX_UNITS
            } else if matches!(
                self.panels,
                Screen::Minimal | Screen::ReflowStack | Screen::Floating
            ) {
                0
            } else {
                1
            },
            vision_picker: self.showcase == Showcase::VisionPicker,
            ..Knobs::default()
        };
        match self.series {
            Series::None => {}
            Series::Running => knobs.observer.series = true,
            Series::Untitled => {
                knobs.observer.series = true;
                knobs.observer.series_title = String::new();
            }
            Series::PlayAll => {
                knobs.observer.series = true;
                knobs.observer.series_length = 5;
                knobs.observer.series_play_all = true;
                knobs.observer.series_game = 3;
                knobs.observer.series_scores = [1, 1];
            }
            Series::Even => {
                knobs.observer.series = true;
                knobs.observer.series_length = 2;
                knobs.observer.series_game = 2;
                knobs.observer.series_scores = [1, 0];
            }
            Series::OpenEnded => {
                knobs.observer.series = true;
                knobs.observer.series_open_ended = true;
                knobs.observer.series_game = 3;
                knobs.observer.series_scores = [1, 1];
            }
            Series::Stretched => {
                knobs.observer.series = true;
                knobs.observer.series_title = LONG_SERIES_TITLE.to_string();
                knobs.observer.series_length = 99;
                knobs.observer.series_game = 24;
                knobs.observer.series_scores = [12, 11];
                knobs.observer.long_names = true;
            }
        }
        self.caster.apply(&mut knobs.observer);
        self.names.apply(&mut knobs.observer);
        // The buildings with chips to read out are the Protoss ones, whose shields every one of
        // them has, so the readings of a building are watched from a Protoss player's side, as is
        // the carrier, which only a Protoss player has.
        if matches!(
            self.showcase,
            Showcase::Producing | Showcase::Constructing | Showcase::Defense | Showcase::Fighters
        ) {
            knobs.observer.races[0] = RaceView::Protoss;
        }
    }
}

/// The scenario's knob section. Returns whether anything changed.
pub fn knobs_ui(k: &mut Knobs, state: &State, ui: &mut egui::Ui) -> bool {
    let mut changed = false;

    ui.label(
        "Which panels are up is the shell's: the dock's own rows and the panel checkboxes above \
         move that.",
    );

    changed |= ui
        .add(egui::Slider::new(&mut k.start_secs, 0..=5400).text("clock start (s)"))
        .changed();
    changed |= ui
        .add(egui::Slider::new(&mut k.players, 2..=MAX_PLAYERS).text("players"))
        .on_hover_text(
            "Two players get the matchup bar's halves, up to two a half get its stacked form, and \
             anything wider gets the corner team cards with the clock alone between them.",
        )
        .changed();
    changed |= ui
        .add(egui::Slider::new(&mut k.team_size, 1..=MAX_PLAYERS).text("players a side"))
        .on_hover_text(
            "How many players a side holds, dealt out in slot order. One is a free-for-all, and a \
             size that does not divide the players leaves the last side short, the way three \
             players at two a side are two against one.",
        )
        .changed();
    k.fill_races();
    for index in 0..k.player_count() {
        let name = NAMES[index % NAMES.len()];
        let team = k.team_of(index);
        ui.horizontal(|ui| {
            ui.label(format!("{name} (team {team}):"));
            for option in RaceView::ALL {
                changed |= ui
                    .selectable_value(&mut k.races[index], option, option.label())
                    .changed();
            }
            changed |= ui
                .checkbox(&mut k.randoms[index], "picked random")
                .changed();
        });
    }
    changed |= ui
        .checkbox(&mut k.supply_blocked, "supply blocked")
        .on_hover_text(
            "Puts the left player's used supply over their cap, the way a razed depot does.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.long_names, "longest names")
        .on_hover_text("Gives every player the longest name the game allows.")
        .changed();
    changed |= ui
        .add(egui::Slider::new(&mut k.production_depth, 0..=16).text("production entries"))
        .changed();
    changed |= ui
        .add(egui::Slider::new(&mut k.control_groups, 0..=10).text("control groups"))
        .on_hover_text("How many of the ten number keys each player has something on.")
        .changed();
    changed |= ui
        .add(egui::Slider::new(&mut k.selection, 0..=SelectionView::MAX_UNITS).text("selection"))
        .on_hover_text(
            "How many units the watcher has selected. One is read out as numbers, several are the \
             unit grid alone, and none leaves the panel on screen saying so.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_building, "selection is producing")
        .on_hover_text(
            "Selects a building part way through a unit with two more queued, which reads out the \
             building's upgrades under its queue.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_cargo, "selection is loaded")
        .on_hover_text(
            "Selects a transport with four units inside it at mixed health, which is what the row \
             of carried units is drawn for.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_constructing, "selection is going up")
        .on_hover_text(
            "Selects a building that is itself still being built, which names the building once \
             and reads its progress as its own.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_morphing, "selection is morphing")
        .on_hover_text(
            "Selects an egg part way through its morph, which has one slot of what it is turning \
             into and its carapace under that.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_summoning, "selection is summoning")
        .on_hover_text(
            "Selects an archon its templar are still merging into, which reads its progress as its \
             own under a summoning label.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_fighters, "selection is building fighters")
        .on_hover_text(
            "Selects a carrier building interceptors in its hangar, which reads out its queue \
             along with its kills and upgrades.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_defense, "selection is static defense")
        .on_hover_text(
            "Selects the first player's static defense with nothing on the way, which reads out \
             its shields and its guns.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_resource, "selection is a resource")
        .on_hover_text(
            "Selects a mineral field with two more stacked on it, which reads out what is left \
             to mine in it and how many are stacked, and has no hit points.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_status, "selection has a status")
        .on_hover_text(
            "Puts a parasite on a lone selected unit or the transport, which writes the game's \
             status line for it at the end of the owner's line.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.selection_spells, "selection under spells")
        .on_hover_text(
            "Puts a parasite, a hallucination and an optical flare on the selection's units in \
             turn, which marks or fades their tiles.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.vision_picker, "vision list open")
        .on_hover_text(
            "Opens the list of players under the minimap's vision button when the scenario \
             starts, the state the button's click leaves it in.",
        )
        .changed();
    changed |= ui
        .checkbox(&mut k.series, "one of a series")
        .on_hover_text(
            "Makes the game one of a best-of series, whose scores and series line the bar carries, \
             and a plate at the top of the screen while the bar is not up. The series panel's \
             own switch is among the host's panels.",
        )
        .changed();
    ui.add_enabled_ui(k.series, |ui| {
        ui.horizontal(|ui| {
            ui.label("series title:");
            changed |= ui
                .text_edit_singleline(&mut k.series_title)
                .on_hover_text("Empty for a series nobody named.")
                .changed();
        });
        changed |= ui
            .checkbox(&mut k.series_open_ended, "open-ended")
            .on_hover_text("The series has no set length: it runs until its host ends it.")
            .changed();
        ui.add_enabled_ui(!k.series_open_ended, |ui| {
            changed |= ui
                .add(egui::Slider::new(&mut k.series_length, 1..=99).text("games"))
                .changed();
            changed |= ui
                .checkbox(&mut k.series_play_all, "play all games")
                .on_hover_text("Every game is played whatever the score, rather than a best of.")
                .changed();
        });
        changed |= ui
            .add(egui::Slider::new(&mut k.series_game, 1..=99).text("game number"))
            .changed();
        for (index, score) in k.series_scores.iter_mut().enumerate() {
            changed |= ui
                .add(egui::Slider::new(score, 0..=50).text(format!("side {} score", index + 1)))
                .changed();
        }
        for (label, line) in [
            ("caster line 1:", &mut k.series_line1),
            ("caster line 2:", &mut k.series_line2),
        ] {
            ui.horizontal(|ui| {
                ui.label(label);
                changed |= ui
                    .add(egui::TextEdit::singleline(line).char_limit(CASTER_LINE_LIMIT))
                    .on_hover_text("Empty for a line that is not set.")
                    .changed();
            });
        }
        ui.horizontal(|ui| {
            ui.label("logo:");
            for logo in SampleLogo::ALL {
                changed |= ui
                    .selectable_value(&mut k.series_logo, logo, logo.label())
                    .changed();
            }
        });
        for (index, name) in k.series_side_names.iter_mut().enumerate() {
            ui.horizontal(|ui| {
                ui.label(format!("side {} name:", index + 1));
                changed |= ui
                    .add(egui::TextEdit::singleline(name).char_limit(SIDE_NAME_LIMIT))
                    .on_hover_text("Empty for a side the host left unnamed.")
                    .changed();
            });
        }
        ui.horizontal(|ui| {
            ui.label("display names:");
            for names in DisplayNames::ALL {
                changed |= ui
                    .selectable_value(&mut k.display_names, names, names.label())
                    .on_hover_text(
                        "The names the series' host shows the players under on every panel that \
                         names one: a sample with Korean and Chinese handles and one as long as a \
                         lobby allows, or every player under one as long as that.",
                    )
                    .changed();
            }
        });
    });
    changed |= ui
        .checkbox(&mut k.map_control, "reports map control")
        .on_hover_text(
            "With this off the bar is not drawn and its dock row is not offered, which is what a \
             game whose map vision can't be read looks like.",
        )
        .changed();

    ui.add_space(4.0);
    ui.label("Click a player on the bar to take their vision; click a production tile to select what is making it.");
    match state.last_selection {
        Some((player_id, item)) => {
            ui.weak(format!("last selected: player {player_id}, entry {item}"))
        }
        None => ui.weak("no production tile clicked yet"),
    };

    changed
}
