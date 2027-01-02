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
    CarriedUnitView, ControlGroupView, ControlGroupsPlayerView, ControlGroupsView, DamageKind,
    EconomyPlayerView, EconomyView, FightDegree, GraphGrouping, GraphLineView, GraphSeries,
    GraphsView, MapControlSideView, MapControlView, MatchupForm, MatchupPlayerView, MatchupView,
    MilitaryPlayerView, MilitaryView, ObserverView, OnScreenPlayerView, OnScreenUnitView,
    OnScreenView, PerspectiveChoice, PerspectiveView, ProductionIcon, ProductionItemView,
    ProductionPlayerView, ProductionProgressView, ProductionView, RaceView, ResourcesLeftView,
    SelectedUnitView, SelectionView, Significance, StatusColor, SubjectProgress,
    TeamCardPlayerView, TeamCardTotalsView, TeamCardView, TeamCardsView, TimelineEventKind,
    TimelineEventView, TimelineView, UnitResearchView, UnitSize, UnitStatusView, UnitUpgradeView,
    UpgradeEffect, WeaponDamageView, team_name,
};
use overlay_ui::shell::PanelPrefs;
use serde::{Deserialize, Serialize};

use crate::host_knobs::PointerTarget;
use crate::knobs::Knobs as AllKnobs;

/// The most players a game of Brood War has, which is as many as anything here reports on.
const MAX_PLAYERS: usize = 8;

/// The longest name the game lets a player carry, which is what the bar's name slot has to survive.
const LONG_NAME: &str = "MaximumLengthName_24ch";

/// The names the fake game's players are given, in slot order.
const NAMES: [&str; MAX_PLAYERS] = [
    "Rhynso", "tec27", "Artosis", "Nyoken", "Sasin", "Dandy", "Cloudy", "KogeT",
];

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

/// A lurker egg, and the lurker it hatches into.
const ZERG_LURKER_EGG: u16 = 0x61;
const ZERG_LURKER: u16 = 0x67;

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
    /// Whether what is selected is a group of eggs hatching into different units among units that
    /// are not morphing, which is the grid whose tiles say what each egg is turning into. Takes the
    /// selection over from the count.
    pub selection_eggs: bool,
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
    /// Whether the host has its players' perspectives recorded for the game, and how the fake game
    /// starts out showing them.
    pub perspective: PerspectiveKnob,
    /// Whether the menu of perspectives the minimap frame's dropdown opens starts open, for the same
    /// reason the vision list's knob is there.
    pub perspective_picker: bool,
}

/// How the fake game starts out with its players' perspectives, which is each state the minimap
/// frame's perspective row is drawn in.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize, Deserialize)]
pub enum PerspectiveKnob {
    /// None recorded: the frame has no perspective row at all.
    #[default]
    Unrecorded,
    /// Every player's recorded, and nobody's shown.
    Recorded,
    /// The first player's shown, with their camera followed.
    Shown,
    /// The first player's shown, with their camera followed and their selection and clicks not
    /// shown, which has one toggle on and one off.
    CameraOnly,
    /// The first player's shown, and the camera taken from theirs by the watcher, part of the way
    /// through the wait before it follows them again.
    Returning,
}

impl PerspectiveKnob {
    const ALL: [PerspectiveKnob; 5] = [
        PerspectiveKnob::Unrecorded,
        PerspectiveKnob::Recorded,
        PerspectiveKnob::Shown,
        PerspectiveKnob::CameraOnly,
        PerspectiveKnob::Returning,
    ];

    fn label(self) -> &'static str {
        match self {
            PerspectiveKnob::Unrecorded => "unrecorded",
            PerspectiveKnob::Recorded => "none shown",
            PerspectiveKnob::Shown => "shown",
            PerspectiveKnob::CameraOnly => "camera only",
            PerspectiveKnob::Returning => "camera returning",
        }
    }

    /// What a render of this state is filed under.
    fn slug(self) -> &'static str {
        match self {
            PerspectiveKnob::Unrecorded => "unrecorded",
            PerspectiveKnob::Recorded => "recorded",
            PerspectiveKnob::Shown => "shown",
            PerspectiveKnob::CameraOnly => "camera-only",
            PerspectiveKnob::Returning => "returning",
        }
    }
}

/// How much of the wait before a followed camera comes back is left in the state that has the
/// watcher holding it: most of it, so the bar standing for it reads as one that has started to
/// drain rather than as an empty or a full one.
const CAMERA_RETURNS_SHARE: f32 = 0.6;

/// The fake game's answer to the perspective controls.
#[derive(Clone, Copy)]
pub struct PerspectiveState {
    /// Which player's perspective is shown, by slot.
    shown: Option<usize>,
    camera: bool,
    actions: bool,
    /// Whether the watcher has taken the camera away from the shown player's.
    overridden: bool,
}

impl PerspectiveState {
    fn from_knob(knob: PerspectiveKnob) -> PerspectiveState {
        let shown = matches!(
            knob,
            PerspectiveKnob::Shown | PerspectiveKnob::CameraOnly | PerspectiveKnob::Returning
        );
        PerspectiveState {
            shown: shown.then_some(0),
            camera: true,
            actions: knob != PerspectiveKnob::CameraOnly,
            overridden: knob == PerspectiveKnob::Returning,
        }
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
            selection_eggs: false,
            selection_summoning: false,
            selection_fighters: false,
            selection_defense: false,
            selection_resource: false,
            selection_status: false,
            selection_spells: false,
            map_control: true,
            vision_picker: false,
            perspective: PerspectiveKnob::default(),
            perspective_picker: false,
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
    /// The perspective the fake game shows, and the knob it was last started out from: moving the
    /// knob starts it out again, and the panels' asks move it in between.
    perspective: PerspectiveState,
    perspective_knob: Option<PerspectiveKnob>,
    /// Whether the menu of perspectives has been opened for a preset that asks for it, once, as
    /// the vision list is.
    pub perspective_picker_opened: bool,
}

impl State {
    pub fn new() -> State {
        State {
            vision: [true; MAX_PLAYERS],
            show_entire_map: false,
            last_selection: None,
            vision_picker_opened: false,
            perspective: PerspectiveState::from_knob(PerspectiveKnob::default()),
            perspective_knob: None,
            perspective_picker_opened: false,
        }
    }

    /// Starts the perspective out the way `knob` asks, if it asks for something else than it last
    /// did.
    pub fn sync_perspective(&mut self, knob: PerspectiveKnob) {
        if self.perspective_knob != Some(knob) {
            self.perspective_knob = Some(knob);
            self.perspective = PerspectiveState::from_knob(knob);
        }
    }

    /// Shows the perspective at `index`, or none, as the game does when asked.
    pub fn show_perspective(&mut self, index: Option<u8>) {
        self.perspective.shown = index.map(usize::from);
        self.perspective.overridden = false;
    }

    /// Answers the perspective key the way the game does: a camera the watcher took is given back
    /// first, and otherwise the key steps to the next of `count` perspectives, or the previous one,
    /// by way of none.
    pub fn cycle_perspective(&mut self, forward: bool, count: usize) {
        if self.perspective.overridden {
            self.perspective.overridden = false;
            return;
        }
        // Nobody shown sits after the last perspective and before the first.
        let current = self.perspective.shown.unwrap_or(count);
        let next = if forward {
            (current + 1) % (count + 1)
        } else {
            (current + count) % (count + 1)
        };
        self.perspective.shown = (next < count).then_some(next);
    }

    pub fn set_perspective_camera(&mut self, follow: bool) {
        self.perspective.camera = follow;
        self.perspective.overridden &= follow;
    }

    pub fn set_perspective_actions(&mut self, show: bool) {
        self.perspective.actions = show;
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
    let matchup = MatchupView {
        players: (0..players)
            .map(|index| matchup_player(knobs, state, index, t))
            .collect(),
        elapsed_secs: game_secs,
        is_replay,
    };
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
        graphs: graphs_view(knobs, graphs, game_secs),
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
        perspective: perspective(knobs, state),
    }
}

/// Every player's perspective, where the knobs have them recorded for the game.
fn perspective(knobs: &Knobs, state: &State) -> Option<PerspectiveView> {
    if knobs.perspective == PerspectiveKnob::Unrecorded {
        return None;
    }
    let players = knobs.player_count();
    let PerspectiveState {
        shown,
        camera,
        actions,
        overridden,
    } = state.perspective;
    let shown = shown.filter(|&index| index < players);
    Some(PerspectiveView {
        choices: (0..players)
            .map(|index| PerspectiveChoice {
                name: player_name(knobs, index),
                color: overlay_ui::kit::theme::player_color(index),
            })
            .collect(),
        shown,
        camera,
        actions,
        camera_returns: (overridden && camera && shown.is_some()).then_some(CAMERA_RETURNS_SHARE),
    })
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

/// The name a panel other than the matchup bar puts on a player.
fn player_name(knobs: &Knobs, index: usize) -> String {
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

/// The graphs panel's lines, of whichever thing the watcher asked to see them of.
///
/// A game with one player per side has only one answer, so the panel is told there is no grouping
/// to name rather than titled with a distinction it does not have.
fn graphs_view(knobs: &Knobs, request: GraphRequest, game_secs: u64) -> GraphsView {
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
                    label: team_name(team),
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
        last_step: 1.0,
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
    if knobs.selection_eggs {
        return SelectionView {
            units: hatching_group(knobs, owner, t),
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

/// What a lone unit of each race fights with: its armor and its size, its weapons, and the weapon
/// those improve with what one hit of it deals, how many hits an attack is and its kind of damage. The icon frames are stand-ins,
/// since nothing here has the game's atlas to draw them from.
struct RaceUpgrades {
    armor: (Upgrade, u32, UnitSize),
    weapons: (Upgrade, &'static str, u32, u32, DamageKind),
}

const ZERG_UPGRADES: RaceUpgrades = RaceUpgrades {
    armor: ((0x11c, 2, "Zerg Carapace"), 0, UnitSize::Medium),
    weapons: (
        (0x122, 1, "Zerg Missile Attacks"),
        "Needle Spines",
        10,
        1,
        DamageKind::Explosive,
    ),
};
const TERRAN_UPGRADES: RaceUpgrades = RaceUpgrades {
    armor: ((0x118, 1, "Terran Infantry Armor"), 0, UnitSize::Small),
    weapons: (
        (0x11f, 1, "Terran Infantry Weapons"),
        "C-10 Canister Rifle",
        10,
        1,
        DamageKind::Concussive,
    ),
};
const PROTOSS_UPGRADES: RaceUpgrades = RaceUpgrades {
    armor: ((0x11d, 1, "Protoss Ground Armor"), 1, UnitSize::Small),
    weapons: (
        (0x125, 2, "Protoss Ground Weapons"),
        "Psi Blades",
        8,
        2,
        DamageKind::Normal,
    ),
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
    let (armor, base, size) = upgrades.armor;
    let (weapons, weapon, damage, hits, kind) = upgrades.weapons;
    let mut views = vec![view(
        armor,
        UpgradeEffect::Armor {
            base,
            bonus: u32::from(armor.1),
            size: Some(size),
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
            kind: Some(kind),
        }]),
    ));
    views
}

/// The upgrades a building of `race` fights with, in the order the game DLL lists them: no armor,
/// since a building has none to upgrade, then shields where the race has any, then `weapons`, each
/// the weapon's name with what one hit of it deals and its kind of damage.
fn building_upgrades(
    race: RaceView,
    weapons: &[(&'static str, u32, DamageKind)],
) -> Vec<UnitUpgradeView> {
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
    let ((frame, _, _), ..) = upgrades.weapons;
    views.extend(weapons.iter().map(|&(name, damage, kind)| UnitUpgradeView {
        icon: unit_icon(frame),
        level: 0,
        name: Some(name.to_string()),
        effect: UpgradeEffect::Damage(vec![WeaponDamageView {
            name: Some(name.to_string()),
            base: damage,
            bonus: 0,
            hits: 1,
            kind: Some(kind),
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
    let ((armor, base, _), (weapons, ..)) = (PROTOSS_UPGRADES.armor, PROTOSS_UPGRADES.weapons);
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
                    size: Some(UnitSize::Large),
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
                    kind: Some(DamageKind::Normal),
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
                UpgradeEffect::Armor {
                    base: 4,
                    bonus: 1,
                    size: Some(UnitSize::Large),
                },
            ),
            upgrade(PLASMA_SHIELDS, UpgradeEffect::Shields),
            upgrade(
                (PROTOSS_INTERCEPTOR, 5, "Protoss Interceptor"),
                UpgradeEffect::Count {
                    damage: 6,
                    bonus: 1,
                    kind: Some(DamageKind::Normal),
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
    let ((frame, level, name), ..) = ZERG_UPGRADES.armor;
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
                size: Some(UnitSize::Medium),
            },
        }],
    }
}

/// What each unit of the group of eggs is, and what it is turning into where it is morphing.
const HATCHING_GROUP: [(u16, Option<u16>); 10] = [
    (ZERG_EGG, Some(37)),
    (ZERG_EGG, Some(37)),
    (ZERG_EGG, Some(37)),
    (ZERG_EGG, Some(38)),
    (ZERG_LURKER_EGG, Some(ZERG_LURKER)),
    (37, None),
    (37, None),
    (38, None),
    // A carrier building an interceptor has something on the way but is not morphing, so it
    // carries no badge.
    (PROTOSS_CARRIER, Some(PROTOSS_INTERCEPTOR)),
    (ZERG_EGG, Some(43)),
];

/// A selection of eggs of the first player's turning into different units, among units of theirs
/// that are not morphing and a carrier that is building something else.
fn hatching_group(knobs: &Knobs, owner: usize, t: f64) -> Vec<SelectedUnitView> {
    HATCHING_GROUP
        .iter()
        .enumerate()
        .map(|(index, &(id, target))| {
            let carrier = id == PROTOSS_CARRIER;
            SelectedUnitView {
                icon: unit_icon(id),
                name: unit_name(id),
                owner_color: overlay_ui::kit::theme::player_color(owner),
                owner_name: player_name(knobs, owner),
                owner: Some(owner as u8),
                hit_points: Some((wave(index as f64 * 1.3, t, 0.05, 200.0).max(1), 200)),
                shields: carrier.then_some((150, 150)),
                energy: None,
                kills: (target.is_none() || carrier).then_some(index as u32),
                status: None,
                hallucination: false,
                parasited: false,
                blind: false,
                building: false,
                resources: None,
                stacked: None,
                production: target.map(|target| ProductionProgressView {
                    icon: unit_icon(target),
                    name: unit_name(target),
                    progress: fraction(t * 0.07 + index as f64 * 0.13),
                    queue: carrier.then(Vec::new),
                    subject: None,
                }),
                cargo: Vec::new(),
                research: Vec::new(),
                upgrades: Vec::new(),
            }
        })
        .collect()
}

/// A building of the first player's that defends with guns of its own, idle: for a race with
/// shields, the reading with every chip a building can have.
fn defense_building(knobs: &Knobs, owner: usize, t: f64) -> SelectedUnitView {
    let race = knobs.race(owner);
    let (id, full_health, weapons): (u16, u32, &[(&'static str, u32, DamageKind)]) = match race {
        RaceView::Zerg => (
            ZERG_DEFENSE,
            300,
            &[("Subterranean Tentacle", 40, DamageKind::Explosive)],
        ),
        RaceView::Terran => (
            TERRAN_DEFENSE,
            200,
            &[("Longbolt Missile", 20, DamageKind::Explosive)],
        ),
        RaceView::Protoss | RaceView::Random => (
            PROTOSS_DEFENSE,
            100,
            &[
                ("STS Photon Cannon", 20, DamageKind::Normal),
                ("STS Photon Cannon", 20, DamageKind::Normal),
            ],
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
        // A transport kills nothing itself, and reads out what its passengers have killed.
        kills: Some((0..CARGO_UNITS).map(carried_kills).sum()),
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
                        kills: Some(carried_kills(slot)),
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

/// What the unit in `slot` of [`loaded_transport`] has killed.
fn carried_kills(slot: usize) -> u32 {
    [3, 0, 5][slot]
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
    /// A group of eggs hatching into different units, among units that are not morphing.
    Hatching,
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
    /// The single unit the knobs default to, in a game with its players' perspectives recorded,
    /// started out as `knob` asks, with `list` open over the minimap's frame, and the players given
    /// the longest names the game allows where `long_names`.
    Perspective {
        knob: PerspectiveKnob,
        list: OpenList,
        long_names: bool,
    },
}

/// Which of the lists hanging over the minimap's frame a preset opens.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum OpenList {
    None,
    Vision,
    Perspectives,
}

impl OpenList {
    /// What a render with this list open is filed under, after the rest of its name.
    fn suffix(self) -> &'static str {
        match self {
            OpenList::None => "",
            OpenList::Vision => "-vision-picker",
            OpenList::Perspectives => "-menu",
        }
    }
}

/// Where a preset rests the pointer, for the readings the overlay only gives while it is hovered.
///
/// An offline render has no pointer of its own, so a screen whose whole point is what the pointer
/// is over has to say where it is.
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
    /// Over the minimap frame's perspective row, in a game with perspectives recorded, whose
    /// card names the key that steps through them.
    MinimapPerspective,
    /// Over the camera toggle on the minimap frame's perspective row, with a perspective shown,
    /// whose card names it.
    PerspectiveCamera,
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
            // On the perspective row's dropdown, along the frame's top.
            Hover::MinimapPerspective => Some(on(
                egui::Id::new("sb_minimap_frame"),
                egui::Align2::LEFT_TOP,
                110.0,
                14.0,
            )),
            // The first of the two toggles at the row's right end, inside the frame's edge.
            Hover::PerspectiveCamera => Some(on(
                egui::Id::new("sb_minimap_frame"),
                egui::Align2::RIGHT_TOP,
                -48.0,
                16.0,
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
            Hover::MinimapPerspective => "minimap-perspective-hover",
            Hover::PerspectiveCamera => "perspective-camera-hover",
            Hover::UpgradeChip => "upgrade-hover",
        }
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
        }
    }

    /// A team game with its players' perspectives recorded, started out as `knob` asks, with `list`
    /// open.
    pub const fn perspective(knob: PerspectiveKnob, list: OpenList, long_names: bool) -> Preset {
        Preset {
            players: 4,
            team_size: 2,
            panels: Screen::Analyst,
            showcase: Showcase::Perspective {
                knob,
                list,
                long_names,
            },
            hover: Hover::None,
        }
    }

    /// A duel watched live with its players' perspectives recorded and one of them shown, which
    /// offers them as a replay does.
    const fn live_perspective() -> Preset {
        Preset {
            players: 2,
            team_size: 1,
            panels: Screen::Live,
            showcase: Showcase::Perspective {
                knob: PerspectiveKnob::Shown,
                list: OpenList::None,
                long_names: false,
            },
            hover: Hover::None,
        }
    }

    pub const ALL: [Preset; 52] = [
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
        Preset::selection_showcase(Showcase::Hatching),
        Preset::selection_showcase(Showcase::Summoning),
        Preset::selection_showcase(Showcase::Fighters),
        Preset::selection_showcase(Showcase::Defense),
        Preset::selection_showcase(Showcase::Resource),
        Preset::selection_showcase(Showcase::Status),
        Preset::selection_showcase(Showcase::Spells),
        // The vision list is shown over a team game, which is the one with a list worth reading.
        Preset::vision_picker(),
        // The perspective row in each of its states, with its toggles both on, one on and one
        // off, and disabled, the one whose name has to give way to the toggles beside it, its menu with a
        // perspective shown and with none, the vision list hanging over the row too, and the row in
        // a game watched live.
        Preset::perspective(PerspectiveKnob::Recorded, OpenList::None, false),
        Preset::perspective(PerspectiveKnob::Shown, OpenList::None, false),
        Preset::perspective(PerspectiveKnob::CameraOnly, OpenList::None, false),
        Preset::perspective(PerspectiveKnob::Returning, OpenList::None, false),
        Preset::perspective(PerspectiveKnob::Returning, OpenList::None, true),
        Preset::perspective(PerspectiveKnob::Shown, OpenList::Perspectives, false),
        Preset::perspective(PerspectiveKnob::Recorded, OpenList::Perspectives, false),
        Preset::perspective(PerspectiveKnob::Shown, OpenList::Vision, false),
        Preset::live_perspective(),
        Preset::hover_showcase(Hover::Graphs),
        Preset::hover_showcase(Hover::DockMatchup),
        Preset::hover_showcase(Hover::TimelineRow),
        Preset::hover_showcase(Hover::TrackMarker),
        Preset::hover_showcase(Hover::JumpChip),
        Preset::hover_showcase(Hover::MinimapVision),
        Preset::hover_showcase(Hover::MinimapPerspective),
        Preset::hover_showcase(Hover::PerspectiveCamera),
        Preset::hover_showcase(Hover::UpgradeChip),
    ];

    /// What a render of this preset is filed under: the shape of its game, then its screen.
    pub fn label(self) -> String {
        match self.showcase {
            Showcase::Producing => return "1v1-selection-building".to_string(),
            Showcase::Loaded => return "1v1-selection-cargo".to_string(),
            Showcase::Constructing => return "1v1-selection-constructing".to_string(),
            Showcase::Morphing => return "1v1-selection-morphing".to_string(),
            Showcase::Hatching => return "1v1-selection-hatching".to_string(),
            Showcase::Summoning => return "1v1-selection-summoning".to_string(),
            Showcase::Fighters => return "1v1-selection-fighters".to_string(),
            Showcase::Defense => return "1v1-selection-defense".to_string(),
            Showcase::Resource => return "1v1-selection-resource".to_string(),
            Showcase::Status => return "1v1-selection-status".to_string(),
            Showcase::Spells => return "1v1-selection-spells".to_string(),
            Showcase::VisionPicker => return format!("{}-vision-picker", self.shape()),
            Showcase::Perspective {
                knob,
                list,
                long_names,
            } => {
                return format!(
                    "{}-perspective-{}{}{}{}",
                    self.shape(),
                    knob.slug(),
                    if self.panels == Screen::Live {
                        "-live"
                    } else {
                        ""
                    },
                    if long_names { "-long-names" } else { "" },
                    list.suffix(),
                );
            }
            Showcase::Knobs => {}
        }
        if self.hover != Hover::None {
            return format!("{}-{}", self.shape(), self.hover.slug());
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
            selection_eggs: self.showcase == Showcase::Hatching,
            selection_summoning: self.showcase == Showcase::Summoning,
            selection_fighters: self.showcase == Showcase::Fighters,
            selection_defense: self.showcase == Showcase::Defense,
            selection_resource: self.showcase == Showcase::Resource,
            selection_status: self.showcase == Showcase::Status,
            long_names: match self.showcase {
                Showcase::Status => true,
                Showcase::Perspective { long_names, .. } => long_names,
                _ => false,
            },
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
            vision_picker: matches!(
                self.showcase,
                Showcase::VisionPicker
                    | Showcase::Perspective {
                        list: OpenList::Vision,
                        ..
                    }
            ),
            perspective: match self.showcase {
                Showcase::Perspective { knob, .. } => knob,
                _ if self.hover == Hover::MinimapPerspective => PerspectiveKnob::Recorded,
                _ if self.hover == Hover::PerspectiveCamera => PerspectiveKnob::Shown,
                _ => PerspectiveKnob::Unrecorded,
            },
            perspective_picker: matches!(
                self.showcase,
                Showcase::Perspective {
                    list: OpenList::Perspectives,
                    ..
                }
            ),
            ..Knobs::default()
        };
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
        .checkbox(&mut k.selection_eggs, "selection is hatching")
        .on_hover_text(
            "Selects eggs turning into different units among units that are not morphing, which \
             puts the unit each egg is becoming on its tile.",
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
    ui.horizontal(|ui| {
        ui.label("perspectives:").on_hover_text(
            "Whether the host has the players' perspectives recorded, and how the fake \
                 game starts out showing them. Moving this starts the game out again; the \
                 minimap's perspective row and key move it in between.",
        );
        for option in PerspectiveKnob::ALL {
            changed |= ui
                .selectable_value(&mut k.perspective, option, option.label())
                .changed();
        }
    });
    changed |= ui
        .checkbox(&mut k.perspective_picker, "perspective menu open")
        .on_hover_text(
            "Opens the menu of perspectives the minimap frame's dropdown opens when the \
             scenario starts, in a game with them recorded.",
        )
        .changed();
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
