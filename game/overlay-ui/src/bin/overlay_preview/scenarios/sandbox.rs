//! A sandbox game's controls ([`overlay_ui::sandbox`]): the bar, the unit palette, the cheats, the
//! remover, the strip that changes the units selected and what workers bring in, on the setup and
//! after it, with one enemy and with seven.

use egui::{Color32, Rect};
use overlay_ui::observer::ProductionIcon;
use overlay_ui::sandbox::{
    Ahead, BaseMinerals, BaseView, BestSpotsView, BlockedTiles, Cheat, FieldRate, FieldView,
    GasSpotView, MapSave, MapUnitView, MapWindow, MeasureView, MiningView, Mode, NEUTRAL_PLAYER,
    PlayerView, Research, ResearchState, SPOT_SIZE, SandboxUi, SandboxView, SelectedUpgradeView,
    SelectionView, SpawnRace, StateUnavailable, TimedReturnView, research_views, spawn_units,
};
use serde::{Deserialize, Serialize};

/// The sandbox controls' knobs.
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Knobs {
    /// Whether the game has run on from its setup.
    pub run: bool,
    /// Whether something was changed since.
    pub edited: bool,
    /// Whether the map file changed and waits to be reloaded.
    pub map_changed: bool,
    /// What the last save of the map file did, whose notice stays up here.
    pub map_save: MapSaveKnob,
    pub paused: bool,
    pub open: OpenKnob,
    /// The units selected.
    pub selection: SelectionKnob,
    /// What workers bring in, if it is shown.
    pub mining: MiningKnob,
    /// How many players the game has, the person among them.
    pub players: u8,
    /// Whether the map runs EUD triggers, so it can't go back to its setup.
    pub eud: bool,
}

impl Default for Knobs {
    fn default() -> Knobs {
        Knobs {
            run: true,
            edited: false,
            map_changed: false,
            map_save: MapSaveKnob::NotSaved,
            paused: false,
            open: OpenKnob::Nothing,
            selection: SelectionKnob::Nothing,
            mining: MiningKnob::Off,
            players: 2,
            eud: false,
        }
    }
}

/// What the last save of the map file did, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MapSaveKnob {
    NotSaved,
    Updated,
    NothingToUpdate,
}

/// The units selected, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SelectionKnob {
    Nothing,
    /// Twelve of an enemy's Zerglings.
    Zerglings,
    /// One High Templar of the person's.
    Templar,
    /// A mineral field.
    Minerals,
}

/// What the mining controls show, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MiningKnob {
    Off,
    /// Shown before any worker has made a full trip, with nothing measured.
    Nothing,
    /// A worker on each mineral field, with nothing measured.
    OneEach,
    /// More workers than mineral fields, and three on gas.
    Crowded,
    /// What was measured, before anyone mines.
    Ahead,
    /// The base in view being measured.
    Measuring,
    /// A worker on each mineral field, one below its best, which is selected.
    BelowBest,
    /// The same worker sent again from the best spots.
    AtBest,
}

impl MiningKnob {
    /// What is brought in at the base the preview's backdrop shows.
    fn view(self) -> Option<MiningView> {
        const FIELDS: [(i32, i32); 9] = [
            (63, 175),
            (32, 204),
            (63, 235),
            (63, 268),
            (32, 304),
            (63, 335),
            (63, 368),
            (95, 400),
            (159, 397),
        ];
        /// What each gives with a worker sent straight to it, and at best.
        const MEASURED: [(u32, u32); 9] = [
            (57, 65),
            (69, 69),
            (65, 65),
            (65, 65),
            (65, 65),
            (65, 65),
            (76, 76),
            (64, 64),
            (65, 65),
        ];
        /// What those give with Return Cargo that gain enough by it.
        const WITH_RETURN: [Option<u32>; 9] =
            [Some(73), None, None, Some(70), None, None, None, None, None];
        /// The way from the first of them to the town hall, without Return Cargo and with it.
        const WALK_ALONE: [(i32, i32); 5] =
            [(139, 196), (150, 214), (168, 228), (190, 236), (215, 240)];
        const WALK: [(i32, i32); 7] = [
            (139, 196),
            (139, 200),
            (135, 203),
            (158, 203),
            (177, 205),
            (196, 211),
            (215, 218),
        ];
        const GEYSER: [i32; 4] = [216, 61, 344, 125];
        const HALL: [i32; 4] = [227, 210, 355, 306];
        let ahead = |(straight, best): (u32, u32)| Ahead {
            straight,
            best: (best > straight).then_some(best),
        };
        let straight = || MEASURED.iter().map(|x| x.0);
        let live = |rates: Vec<u32>, bests: Vec<Option<u32>>| {
            rates
                .into_iter()
                .zip(bests)
                .map(|(per_minute, best)| FieldRate::MineralsMined { per_minute, best })
                .collect::<Vec<_>>()
        };
        let mined = |rates: &[FieldRate]| {
            let sum = rates.iter().map(|x| match x {
                FieldRate::MineralsMined { per_minute, .. } => *per_minute,
                _ => 0,
            });
            Some(BaseMinerals::Mined(sum.sum()))
        };
        let bests = || MEASURED.iter().map(|x| Some(x.1)).collect();
        let geyser_ahead = FieldRate::Gas {
            three: 246,
            four: Some(306),
        };
        let (rates, geyser, gas) = match self {
            MiningKnob::Off => return None,
            MiningKnob::Nothing => (Vec::new(), None, None),
            MiningKnob::OneEach => (live(straight().collect(), vec![None; 9]), None, None),
            MiningKnob::Crowded => {
                let rates = vec![93, 97, 51, 77, 58, 93, 115, 102, 108];
                let geyser = Some(FieldRate::GasMined(306));
                (live(rates, vec![None; 9]), geyser, Some(306))
            }
            MiningKnob::Ahead => {
                let rates = MEASURED.map(|x| FieldRate::Minerals(ahead(x))).to_vec();
                (rates, Some(geyser_ahead), None)
            }
            MiningKnob::Measuring => (vec![FieldRate::Pending; 9], None, None),
            MiningKnob::BelowBest => {
                let rates = live(straight().collect(), bests());
                (rates, Some(geyser_ahead), None)
            }
            MiningKnob::AtBest => {
                let rates = MEASURED.iter().map(|x| x.1).collect();
                (live(rates, bests()), Some(geyser_ahead), None)
            }
        };
        let minerals = match self {
            MiningKnob::Ahead => Some(BaseMinerals::Ahead {
                workers: 9,
                rate: ahead((straight().sum(), MEASURED.iter().map(|x| x.1).sum())),
            }),
            MiningKnob::Nothing | MiningKnob::Measuring => None,
            _ => mined(&rates),
        };
        let has_strip = matches!(self, MiningKnob::BelowBest | MiningKnob::AtBest);
        Some(MiningView {
            fields: FIELDS
                .into_iter()
                .zip(rates)
                .zip(WITH_RETURN)
                .map(|(((x, y), rate), with_return)| FieldView {
                    area: [x, y, x + 64, y + 32],
                    rate,
                    with_return: with_return.filter(|_| has_strip || self == MiningKnob::Ahead),
                })
                .chain(geyser.map(|rate| FieldView {
                    area: GEYSER,
                    rate,
                    with_return: None,
                }))
                .collect(),
            bases: (minerals.is_some() || gas.is_some())
                .then_some(BaseView {
                    area: HALL,
                    minerals,
                    gas,
                })
                .into_iter()
                .collect(),
            best_spots: has_strip.then(|| BestSpotsView {
                spots: (0..10)
                    .map(|x| (152 + x * SPOT_SIZE, 168))
                    .chain([(160, 104), (152, 192), (160, 192)])
                    .collect(),
                per_minute: 65,
            }),
            gas_spot: geyser.is_some().then(|| GasSpotView {
                unit_id: 156,
                position: (400, 160),
                geyser: (280, 93),
                per_minute: 306,
            }),
            timed_return: has_strip.then(|| TimedReturnView {
                walk: WALK.to_vec(),
                walk_alone: WALK_ALONE.to_vec(),
                press_at: WALK[..3].to_vec(),
                press_after: (0.0, 0.42),
            }),
            return_key: "C".into(),
            measure: match self {
                MiningKnob::Nothing | MiningKnob::OneEach => Some(MeasureView::Offered),
                MiningKnob::Measuring => Some(MeasureView::Running {
                    finished_bases: 2,
                    total_bases: 13,
                }),
                _ => None,
            },
        })
    }
}

/// What the controls have open or in hand, as the preview persists it.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum OpenKnob {
    Nothing,
    /// The bar's menu.
    More,
    /// The unit palette, on the person's units.
    Palette,
    /// The unit palette, on the map's own.
    Neutral,
    /// The unit palette, with the menu of whom to give the units selected to.
    Give,
    /// The unit palette, with the upgrades of the units selected.
    Upgrades,
    /// Twelve of an enemy's Zerglings in hand to place.
    Unit,
    /// Two Barracks in hand to place.
    Building,
    /// A mineral field in hand to place.
    Minerals,
    Remover,
    /// The cheats, on the person.
    Cheats,
    /// The cheats, on an enemy.
    EnemyCheats,
    /// The cheats, on every enemy.
    AllEnemies,
    /// The palette and the cheats, both on an enemy.
    Both,
}

impl OpenKnob {
    /// Whether the unit palette is out with it.
    fn has_palette(self) -> bool {
        !matches!(
            self,
            OpenKnob::Nothing
                | OpenKnob::More
                | OpenKnob::Remover
                | OpenKnob::Cheats
                | OpenKnob::EnemyCheats
                | OpenKnob::AllEnemies
        )
    }

    /// Opens it in a sandbox game's controls showing `view`, closing whatever else was open.
    pub fn apply(self, sandbox: &mut SandboxUi, view: &SandboxView) {
        sandbox.show_cheats(false);
        sandbox.set_palette_out(self.has_palette());
        sandbox.place_for(
            match self {
                OpenKnob::Unit | OpenKnob::Both => ENEMY,
                OpenKnob::Neutral | OpenKnob::Minerals => NEUTRAL_PLAYER,
                _ => 0,
            },
            view,
        );
        sandbox.take_in_hand(match self {
            OpenKnob::Unit | OpenKnob::Both => Some((ZERGLING, 12)),
            OpenKnob::Building => Some((BARRACKS, 2)),
            OpenKnob::Minerals => Some((MINERAL_FIELD, 1)),
            _ => None,
        });
        match self {
            OpenKnob::More => sandbox.open_more(),
            OpenKnob::Give => sandbox.open_give(),
            OpenKnob::Upgrades => sandbox.open_unit_upgrades(),
            OpenKnob::Remover => sandbox.take_remover(),
            OpenKnob::Cheats => sandbox.show_research(0, true, SpawnRace::Terran),
            OpenKnob::EnemyCheats | OpenKnob::Both => {
                sandbox.show_research(ENEMY, false, SpawnRace::Terran);
            }
            OpenKnob::AllEnemies => sandbox.show_all_enemies(),
            _ => (),
        }
    }
}

/// The enemy the controls are shown on.
const ENEMY: u8 = 1;
const MINERAL_FIELD: u16 = 176;
const ZERGLING: u16 = 37;
const BARRACKS: u16 = 111;

/// Rules that keep buildings off the tiles right of the 13th.
fn uneven_ground(_: u16, _: u8, at: (i32, i32)) -> BlockedTiles {
    let mut blocked = BlockedTiles::default();
    let (left, columns) = (at.0 / 32 - 2, 4);
    for column in (0..columns).filter(|&x| left + x > 12) {
        for row in 0..3 {
            blocked.block(column as usize, row);
        }
    }
    blocked
}

/// A one-click state of the sandbox controls.
#[derive(Clone, Copy)]
pub enum Preset {
    /// Running, nothing but the bar up.
    Running,
    /// The bar's menu open.
    More,
    /// The unit palette on the person's units.
    You,
    /// Placing an enemy's Zerglings, the pointer over the map.
    Units,
    /// The same with seven enemies to pick from.
    ManyEnemies,
    /// Placing Barracks where one of them can't go.
    Buildings,
    /// Placing a mineral field.
    Minerals,
    /// Removing the unit under the pointer.
    Remover,
    /// An enemy's Zerglings selected.
    Selection,
    /// A caster selected, with the menu of whom to give it to.
    Give,
    /// An enemy's Zerglings selected, with their upgrades open.
    UnitUpgrades,
    /// A mineral field selected.
    SelectedMinerals,
    Cheats,
    /// The cheats on one of seven enemies.
    EnemyCheats,
    AllEnemies,
    /// Everything the controls can have up at once, with seven enemies.
    Everything,
    /// Standing on the setup, as after it is made the restart point.
    Setup,
    /// Paused after the setup with something changed since.
    PausedEdited,
    /// Paused on a map that can't go back to its setup.
    NoReturn,
    /// The map file changed, which takes starting the game again.
    MapChanged,
    /// The same, with a panel out on either side.
    MapChangedBetweenPanels,
    /// A save of the map file changed the running game.
    MapUpdated,
    /// A save of the map file had nothing new for the game, with a panel out on either side.
    MapNothingToUpdate,
    /// What a worker on each mineral field brings in.
    Mining,
    /// What more workers than mineral fields and three on gas bring in, with a panel out on either
    /// side.
    MiningCrowded,
    /// What every mineral field, geyser and base could give, before anyone mines.
    MiningAhead,
    MiningMeasuring,
    MiningMeasuringBetweenPanels,
    /// The offer to measure the map under the notice that it changed, with a panel out on either
    /// side.
    MiningOfferedBetweenPanels,
    /// A worker that brings in less than it could, with where to send it from.
    MiningBelowBest,
    /// The same worker sent from there.
    MiningAtBest,
}

impl Preset {
    pub const ALL: [Preset; 31] = [
        Preset::Running,
        Preset::More,
        Preset::You,
        Preset::Units,
        Preset::ManyEnemies,
        Preset::Buildings,
        Preset::Minerals,
        Preset::Remover,
        Preset::Selection,
        Preset::Give,
        Preset::UnitUpgrades,
        Preset::SelectedMinerals,
        Preset::Cheats,
        Preset::EnemyCheats,
        Preset::AllEnemies,
        Preset::Everything,
        Preset::Setup,
        Preset::PausedEdited,
        Preset::NoReturn,
        Preset::MapChanged,
        Preset::MapChangedBetweenPanels,
        Preset::MapUpdated,
        Preset::MapNothingToUpdate,
        Preset::Mining,
        Preset::MiningCrowded,
        Preset::MiningAhead,
        Preset::MiningMeasuring,
        Preset::MiningMeasuringBetweenPanels,
        Preset::MiningOfferedBetweenPanels,
        Preset::MiningBelowBest,
        Preset::MiningAtBest,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Preset::Running => "running",
            Preset::More => "more",
            Preset::You => "you",
            Preset::Units => "units",
            Preset::ManyEnemies => "many-enemies",
            Preset::Buildings => "buildings",
            Preset::Minerals => "minerals",
            Preset::Remover => "remover",
            Preset::Selection => "selection",
            Preset::Give => "give",
            Preset::UnitUpgrades => "unit-upgrades",
            Preset::SelectedMinerals => "selected-minerals",
            Preset::Cheats => "cheats",
            Preset::EnemyCheats => "enemy-cheats",
            Preset::AllEnemies => "all-enemies",
            Preset::Everything => "everything",
            Preset::Setup => "setup",
            Preset::PausedEdited => "paused-edited",
            Preset::NoReturn => "no-return",
            Preset::MapChanged => "map-changed",
            Preset::MapChangedBetweenPanels => "map-changed-between-panels",
            Preset::MapUpdated => "map-updated",
            Preset::MapNothingToUpdate => "map-nothing-to-update",
            Preset::Mining => "mining",
            Preset::MiningCrowded => "mining-crowded",
            Preset::MiningAhead => "mining-ahead",
            Preset::MiningMeasuring => "mining-measuring",
            Preset::MiningMeasuringBetweenPanels => "mining-measuring-between-panels",
            Preset::MiningOfferedBetweenPanels => "mining-offered-between-panels",
            Preset::MiningBelowBest => "mining-below-best",
            Preset::MiningAtBest => "mining-at-best",
        }
    }

    pub fn apply(self, knobs: &mut crate::knobs::Knobs) {
        const OVER_THE_MAP: (f32, f32) = (760.0, 330.0);
        let sandbox = &mut knobs.sandbox;
        *sandbox = Knobs::default();
        knobs.host.pointer = None;
        knobs.host.pointer_on = None;
        let mut place = |sandbox: &mut Knobs, open| {
            sandbox.open = open;
            knobs.host.pointer = Some(OVER_THE_MAP);
        };
        match self {
            Preset::Running => (),
            Preset::More => sandbox.open = OpenKnob::More,
            Preset::You => sandbox.open = OpenKnob::Palette,
            Preset::Units => place(sandbox, OpenKnob::Unit),
            Preset::ManyEnemies => {
                place(sandbox, OpenKnob::Unit);
                sandbox.players = 8;
            }
            Preset::Buildings => place(sandbox, OpenKnob::Building),
            Preset::Minerals => place(sandbox, OpenKnob::Minerals),
            Preset::Remover => place(sandbox, OpenKnob::Remover),
            Preset::Selection => {
                sandbox.open = OpenKnob::Palette;
                sandbox.selection = SelectionKnob::Zerglings;
            }
            Preset::Give => {
                sandbox.open = OpenKnob::Give;
                sandbox.selection = SelectionKnob::Templar;
                sandbox.players = 8;
            }
            Preset::UnitUpgrades => {
                sandbox.open = OpenKnob::Upgrades;
                sandbox.selection = SelectionKnob::Zerglings;
            }
            Preset::SelectedMinerals => {
                sandbox.open = OpenKnob::Neutral;
                sandbox.selection = SelectionKnob::Minerals;
            }
            Preset::Cheats => sandbox.open = OpenKnob::Cheats,
            Preset::EnemyCheats => {
                sandbox.open = OpenKnob::EnemyCheats;
                sandbox.players = 8;
            }
            Preset::AllEnemies => {
                sandbox.open = OpenKnob::AllEnemies;
                sandbox.players = 8;
            }
            Preset::Everything => {
                sandbox.open = OpenKnob::Both;
                sandbox.selection = SelectionKnob::Templar;
                sandbox.players = 8;
                sandbox.paused = true;
            }
            Preset::Setup => {
                sandbox.run = false;
                sandbox.paused = true;
            }
            Preset::PausedEdited => {
                sandbox.paused = true;
                sandbox.edited = true;
            }
            Preset::NoReturn => {
                sandbox.paused = true;
                sandbox.eud = true;
            }
            Preset::MapChanged => sandbox.map_changed = true,
            Preset::MapChangedBetweenPanels => {
                sandbox.open = OpenKnob::Both;
                sandbox.map_changed = true;
            }
            Preset::MapUpdated => sandbox.map_save = MapSaveKnob::Updated,
            Preset::MapNothingToUpdate => {
                sandbox.open = OpenKnob::Both;
                sandbox.map_save = MapSaveKnob::NothingToUpdate;
            }
            Preset::Mining => sandbox.mining = MiningKnob::OneEach,
            Preset::MiningCrowded => {
                sandbox.open = OpenKnob::Both;
                sandbox.mining = MiningKnob::Crowded;
            }
            Preset::MiningAhead => sandbox.mining = MiningKnob::Ahead,
            Preset::MiningMeasuring => sandbox.mining = MiningKnob::Measuring,
            Preset::MiningMeasuringBetweenPanels => {
                sandbox.open = OpenKnob::Both;
                sandbox.mining = MiningKnob::Measuring;
            }
            Preset::MiningOfferedBetweenPanels => {
                sandbox.open = OpenKnob::Both;
                sandbox.map_changed = true;
                sandbox.mining = MiningKnob::Nothing;
            }
            Preset::MiningBelowBest => sandbox.mining = MiningKnob::BelowBest,
            Preset::MiningAtBest => sandbox.mining = MiningKnob::AtBest,
        }
    }
}

/// The players of the biggest game, the person first.
const PLAYERS: [(&str, [u8; 3], SpawnRace); 8] = [
    ("claude-2", [112, 48, 20], SpawnRace::Terran),
    ("Baelrog Brood", [244, 4, 4], SpawnRace::Zerg),
    ("Auriga Tribe", [16, 128, 32], SpawnRace::Protoss),
    ("Epsilon Squadron", [140, 156, 196], SpawnRace::Terran),
    ("Tiamat Brood", [248, 140, 20], SpawnRace::Zerg),
    ("Akilae Tribe", [252, 252, 56], SpawnRace::Protoss),
    ("Mar Sara", [128, 128, 16], SpawnRace::Terran),
    ("Jormungand Brood", [76, 111, 224], SpawnRace::Zerg),
];

/// The upgrade `id` of the units selected, at `level` out of `most`.
fn unit_upgrade(id: u8, level: u8, most: u8) -> SelectedUpgradeView {
    SelectedUpgradeView {
        upgrade: id,
        name: format!("Upgrade {id}"),
        icon: ProductionIcon {
            texture: None,
            index: u16::from(id),
            size: None,
            margin: 0.0,
            wireframe: None,
        },
        level,
        most,
    }
}

/// The view the knobs describe, as the game would build it for a game on The Gardens.
pub fn build_view(knobs: &Knobs, screen: Rect) -> SandboxView {
    let player = |id: u8, name: &str, [r, g, b]: [u8; 3], race| PlayerView {
        id,
        name: name.into(),
        color: Color32::from_rgb(r, g, b),
        race: Some(race),
        you: id == 0,
        minerals: 50,
        gas: 0,
        research: {
            let mut research = ResearchState::default();
            for id in [0, 1, 2, 7, 8, 9] {
                research.most[id] = 3;
            }
            if id == 0 {
                research.levels[7] = 2;
                research.levels[16] = 1;
                research.techs = 1;
            } else {
                research.levels = research.most;
                research.techs = u64::MAX;
            }
            research
        },
    };
    let selection = |units: (u16, u8), owner, hit_points, energy: Option<(u32, u32)>, resources| {
        SelectionView {
            count: usize::from(units.1),
            kinds: vec![units],
            owner,
            hit_points,
            max_hit_points: hit_points,
            // The one caster it shows is a Protoss one.
            shields: energy.map(|_| (24, 40)),
            energy,
            upgrades: match resources {
                Some(_) => Vec::new(),
                None => vec![
                    unit_upgrade(3, 2, 3),
                    unit_upgrade(28, 1, 1),
                    unit_upgrade(27, 0, 1),
                ],
            },
            resources,
        }
    };
    let units = spawn_units(|unit_id| {
        let name = match unit_id {
            0 => "Terran Marine",
            7 => "Terran SCV",
            37 => "Zerg Zergling",
            38 => "Zerg Hydralisk",
            41 => "Zerg Drone",
            43 => "Zerg Mutalisk",
            65 => "Protoss Zealot",
            66 => "Protoss Dragoon",
            _ => match unit_id {
                0..=34 | 58 | 106..=125 => "Terran Unit",
                37..=50 | 62 | 103 | 130..=149 => "Zerg Unit",
                89..=96 => "Critter",
                173..=175 | 189.. => "Map Building",
                176..=178 => "Mineral Field",
                188 => "Vespene Geyser",
                _ => "Protoss Unit",
            },
        };
        let footprint = match unit_id {
            37 => (16, 16),
            176..=178 => (64, 32),
            106.. => (128, 96),
            _ => (20, 20),
        };
        (name.to_string(), None, footprint, unit_id >= 106)
    });
    SandboxView {
        mode: match knobs.run {
            true => Mode::Run,
            false => Mode::Setup,
        },
        clock: if knobs.run { 3254 } else { 0 },
        setup_clock: 0,
        edited: knobs.edited,
        map_changed: knobs.map_changed,
        map_save: match knobs.map_save {
            MapSaveKnob::NotSaved => None,
            MapSaveKnob::Updated => Some(MapSave {
                number: 1,
                updated: true,
            }),
            MapSaveKnob::NothingToUpdate => Some(MapSave {
                number: 2,
                updated: false,
            }),
        },
        in_front: knobs.map_save == MapSaveKnob::NotSaved,
        paused: knobs.paused,
        speed: 2,
        state_unavailable: knobs.eud.then_some(StateUnavailable::EudTriggers),
        cheats: Cheat::ALL
            .into_iter()
            .map(|cheat| (cheat, cheat == Cheat::RevealMap))
            .collect(),
        players: PLAYERS
            .into_iter()
            .zip(0..knobs.players)
            .map(|((name, color, race), id)| player(id, name, color, race))
            .collect(),
        units,
        research: match knobs.open {
            OpenKnob::Cheats | OpenKnob::EnemyCheats | OpenKnob::Both => {
                research_views(SpawnRace::Terran, |research| {
                    let (name, index) = match research {
                        Research::Upgrade(id) => (format!("Upgrade {id}"), id),
                        Research::Tech(id) => (format!("Technology {id}"), id),
                    };
                    let icon = ProductionIcon {
                        texture: None,
                        index: u16::from(index),
                        size: None,
                        margin: 0.0,
                        wireframe: None,
                    };
                    (name, icon)
                })
            }
            _ => Vec::new(),
        },
        selection: match knobs.selection {
            SelectionKnob::Nothing => None,
            SelectionKnob::Zerglings => Some(selection((ZERGLING, 12), ENEMY, 12 * 35, None, None)),
            SelectionKnob::Templar => Some(selection((67, 1), 0, 40, Some((50, 200)), None)),
            SelectionKnob::Minerals => {
                let minerals = (MINERAL_FIELD, 1);
                Some(selection(minerals, NEUTRAL_PLAYER, 0, None, Some(1492)))
            }
        },
        units_on_map: vec![
            MapUnitView {
                id: 1,
                area: [300, 120, 364, 152],
                is_resource: true,
            },
            MapUnitView {
                id: 2,
                area: [310, 130, 380, 190],
                is_resource: false,
            },
        ],
        mining: knobs.mining.view(),
        map_window: MapWindow {
            origin: (0, 0),
            points_per_pixel: screen.width() / 853.0,
        },
        building_rules: Some(uneven_ground),
        ..SandboxView::default()
    }
}

pub fn knobs_ui(knobs: &mut crate::knobs::Knobs, ui: &mut egui::Ui) -> bool {
    let mut changed = false;
    ui.horizontal_wrapped(|ui| {
        ui.label("Preset:");
        for preset in Preset::ALL {
            if ui.button(preset.label()).clicked() {
                preset.apply(knobs);
                changed = true;
            }
        }
    });
    let sandbox = &mut knobs.sandbox;
    ui.add_space(4.0);
    changed |= ui.checkbox(&mut sandbox.run, "run on").changed();
    changed |= ui.checkbox(&mut sandbox.edited, "changed since").changed();
    changed |= ui
        .checkbox(&mut sandbox.map_changed, "map file changed")
        .changed();
    ui.horizontal(|ui| {
        ui.label("Map file:");
        for (save, label) in [
            (MapSaveKnob::NotSaved, "not saved"),
            (MapSaveKnob::Updated, "updated"),
            (MapSaveKnob::NothingToUpdate, "nothing to update"),
        ] {
            changed |= ui.radio_value(&mut sandbox.map_save, save, label).changed();
        }
    });
    changed |= ui.checkbox(&mut sandbox.paused, "paused").changed();
    changed |= ui.checkbox(&mut sandbox.eud, "EUD map").changed();
    changed |= ui
        .add(egui::Slider::new(&mut sandbox.players, 1..=8).text("players"))
        .changed();
    ui.horizontal_wrapped(|ui| {
        ui.label("Open:");
        for (open, label) in [
            (OpenKnob::Nothing, "nothing"),
            (OpenKnob::More, "more"),
            (OpenKnob::Palette, "palette"),
            (OpenKnob::Neutral, "neutral"),
            (OpenKnob::Give, "give to"),
            (OpenKnob::Upgrades, "unit upgrades"),
            (OpenKnob::Unit, "unit in hand"),
            (OpenKnob::Building, "building in hand"),
            (OpenKnob::Minerals, "minerals in hand"),
            (OpenKnob::Remover, "remover"),
            (OpenKnob::Cheats, "cheats"),
            (OpenKnob::EnemyCheats, "enemy's cheats"),
            (OpenKnob::AllEnemies, "all enemies"),
            (OpenKnob::Both, "palette and cheats"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.open, open, label)
                .changed();
        }
    });
    ui.horizontal_wrapped(|ui| {
        ui.label("Selected:");
        for (selection, label) in [
            (SelectionKnob::Nothing, "nothing"),
            (SelectionKnob::Zerglings, "zerglings"),
            (SelectionKnob::Templar, "high templar"),
            (SelectionKnob::Minerals, "minerals"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.selection, selection, label)
                .changed();
        }
    });
    ui.horizontal_wrapped(|ui| {
        ui.label("Mining:");
        for (mining, label) in [
            (MiningKnob::Off, "off"),
            (MiningKnob::Nothing, "nothing yet"),
            (MiningKnob::OneEach, "one worker each"),
            (MiningKnob::Crowded, "crowded"),
            (MiningKnob::Ahead, "measured"),
            (MiningKnob::Measuring, "being measured"),
            (MiningKnob::BelowBest, "one below its best"),
            (MiningKnob::AtBest, "all at their best"),
        ] {
            changed |= ui
                .selectable_value(&mut sandbox.mining, mining, label)
                .changed();
        }
    });
    changed
}
