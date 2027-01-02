//! What the sandbox's controls say of mining: what the workers bring in now, and what the app
//! measured that they could.

use std::collections::HashMap;

use bw_dat::Unit;
use overlay_ui::sandbox::{
    Ahead, BaseMinerals, BaseView, BestSpotsView, FieldRate, FieldView, GasSpotView, MiningView,
    TimedReturnView,
};

use super::BwVars;
use super::sandbox_controls::{is_seen, unit_area};
use crate::app_messages::{MapPoint, MiningBase, PatchRate, TimedReturn};
use crate::bw::get_bw;
use crate::bw::players::AssignedRace;
use crate::bw_scr::sandbox::{self, BestRates, MinedField, PanelState, PerMinute, return_cargo};

/// From how much more a minute on something is said to make a difference to what is brought in.
const DIFFERENCE: u32 = 2;

/// How long a frame takes at Fastest, in seconds.
const FRAME: f32 = 0.042;

/// The size of a town hall, in map pixels.
const HALL_SIZE: [i32; 2] = [128, 96];

/// A mineral field, a geyser or a gas building as it stands on the map.
#[derive(Clone, Debug)]
struct Field {
    position: MapPoint,
    area: [i32; 4],
    is_minerals: bool,
    /// Whether the person sees it now.
    is_seen: bool,
    /// Whether they know what is there: they see it now, or have explored the ground.
    is_known: bool,
    per_minute: PerMinute,
    /// How many workers mine it.
    workers: usize,
    /// The race of the worker that brings in all it gives, unless there is another one at it.
    lone_worker: Option<AssignedRace>,
}

/// A town hall workers bring something to, in sight of the person.
#[derive(Clone, Debug)]
struct Hall {
    position: MapPoint,
    area: [i32; 4],
    per_minute: PerMinute,
}

/// What there is to say something of.
#[derive(Clone, Debug, Default)]
struct Scene {
    fields: Vec<Field>,
    halls: Vec<Hall>,
    /// The race to show what could be brought in for.
    race: Option<AssignedRace>,
    /// The field the worker selected mines or was last sent to, if that is all that is selected.
    selected: Option<MapPoint>,
    /// How many frames before a command is to act its key has to be pressed.
    input_delay: u32,
}

/// What the controls say of mining, or `None` while they don't show it.
pub(super) fn mining_view(bw: &BwVars, state: &PanelState) -> Option<MiningView> {
    // SAFETY: The overlay is built in the game's draw, on its main thread.
    let mined = unsafe { sandbox::mined() }?;
    let seen = |unit: Unit| is_seen(unit, state.visions);
    let is_known = |[x, y]: MapPoint| {
        state.map_revealed || unsafe { sandbox::explored_by(x, y) } & state.visions != 0
    };
    let mut miners: HashMap<usize, MinedField> = mined
        .fields
        .into_iter()
        .map(|x| (*x.unit as usize, x))
        .collect();
    let fields = bw
        .active_units
        .filter(|&unit| is_field(unit) && !sandbox::is_dying_or_erased(unit))
        .map(|unit| {
            let miners = miners.remove(&(*unit as usize));
            let position = center(unit);
            Field {
                position,
                area: unit_area(unit),
                is_minerals: is_minerals(unit),
                is_seen: seen(unit),
                is_known: seen(unit) || is_known(position),
                per_minute: miners.as_ref().map(|x| x.per_minute).unwrap_or_default(),
                workers: miners.as_ref().map_or(0, |x| x.workers),
                lone_worker: miners
                    .and_then(|x| x.lone_worker)
                    .and_then(sandbox::worker_race),
            }
        })
        .collect();
    let halls = mined
        .bases
        .into_iter()
        .filter(|&(unit, _)| seen(unit))
        .map(|(unit, per_minute)| Hall {
            position: center(unit),
            area: unit_area(unit),
            per_minute,
        })
        .collect();
    let selection: Vec<Unit> = bw.client_selection.iter().flatten().copied().collect();
    let gas_spot = gas_spot(&selection);
    let person = state.players.iter().find(|x| x.you);
    let selected = match selection[..] {
        [worker] if worker.id().is_worker() => unsafe { sandbox::field_of_worker(worker) },
        _ => None,
    };
    let scene = Scene {
        fields,
        halls,
        race: sandbox::shown_race(selection, person.and_then(|x| x.race)),
        selected: selected.map(center),
        input_delay: return_cargo::input_delay(),
    };
    Some(MiningView {
        gas_spot,
        return_key: return_cargo::key(),
        ..sandbox::with_best_rates(|best| scene.view(best, is_known))
    })
}

/// Where a building has the geyser in `selection` give more.
fn gas_spot(selection: &[Unit]) -> Option<GasSpotView> {
    let geyser = sandbox::selected_geyser(selection)?;
    // SAFETY: The overlay is built in the game's draw, on its main thread.
    let (building, spot) = unsafe { sandbox::best_gas_spot(get_bw(), geyser) }?;
    Some(GasSpotView {
        unit_id: building.0,
        position: (spot.position[0], spot.position[1]),
        geyser: (geyser[0], geyser[1]),
        per_minute: whole(spot.per_minute),
    })
}

/// Whether `unit` is a mineral field, a geyser or a gas building.
fn is_field(unit: Unit) -> bool {
    unit.id().is_resource_container() || unit.id().is_gas_building()
}

fn is_minerals(unit: Unit) -> bool {
    use bw_dat::unit::{MINERAL_FIELD_1, MINERAL_FIELD_2, MINERAL_FIELD_3};
    matches!(
        unit.id(),
        MINERAL_FIELD_1 | MINERAL_FIELD_2 | MINERAL_FIELD_3
    )
}

fn center(unit: Unit) -> MapPoint {
    let position = unit.position();
    [i32::from(position.x), i32::from(position.y)]
}

fn whole(per_minute: f32) -> u32 {
    per_minute.round() as u32
}

/// What workers would bring in, sent straight to their fields or from the best spots.
fn ahead(straight: f32, best: f32) -> Ahead {
    let (straight, best) = (whole(straight), whole(best));
    Ahead {
        straight,
        best: (best >= straight + DIFFERENCE).then_some(best),
    }
}

/// The box a town hall stands in at `position`.
fn hall_area([x, y]: MapPoint) -> [i32; 4] {
    let [width, height] = HALL_SIZE;
    let (left, top) = (x - width / 2, y - height / 2);
    [left, top, left + width, top + height]
}

/// Whether town halls at `a` and `b` would stand on each other.
fn is_same_place(a: MapPoint, b: MapPoint) -> bool {
    (a[0] - b[0]).abs() < HALL_SIZE[0] && (a[1] - b[1]).abs() < HALL_SIZE[1]
}

impl Field {
    /// What the workers on a mineral field bring in, as far as the person sees it.
    fn mined(&self) -> Option<f32> {
        self.per_minute.minerals.filter(|_| self.is_seen)
    }
}

impl Scene {
    /// What to say of it with what is known of the map's bases. `is_known` tells whether the person
    /// knows the ground at a map pixel.
    fn view(&self, best: &BestRates, is_known: impl Fn(MapPoint) -> bool) -> MiningView {
        MiningView {
            fields: self
                .fields
                .iter()
                .filter_map(|field| {
                    let rate = match field.is_minerals {
                        true => self.minerals(field, best),
                        false => self.gas(field, best),
                    };
                    let timed = field.is_minerals.then(|| self.timed_return(field, best));
                    Some(FieldView {
                        area: field.area,
                        rate: rate?,
                        with_return: timed.flatten().map(|x| whole(x.per_minute)),
                    })
                })
                .collect(),
            bases: self.bases(best, is_known),
            best_spots: self.best_spots(best),
            gas_spot: None,
            timed_return: self.timed_return_view(best),
            return_key: String::new(),
            measure: best.measure_view(),
        }
    }

    /// What was measured of a mineral field: for the worker that has it to itself once it is mined,
    /// and for the race shown until then.
    fn measured<'a>(&self, field: &Field, best: &'a BestRates) -> Option<&'a PatchRate> {
        // With more workers than mineral fields, none of them has one to itself for long.
        let base = best.base_with_minerals(field.position);
        let base = base.filter(|x| !self.is_crowded(x))?;
        let race = match field.mined() {
            Some(_) => Some(field.lone_worker?),
            None => self.race.filter(|_| field.is_known),
        };
        let patches = &base.race(race)?.patches;
        let patch = patches.iter().find(|x| x.position == field.position)?;
        patch.rate.as_ref()
    }

    /// What pressing Return Cargo does for the worker on a mineral field, if it gains enough.
    fn timed_return<'a>(&self, field: &Field, best: &'a BestRates) -> Option<&'a TimedReturn> {
        self.measured(field, best)?.timed_return.as_ref()
    }

    /// What to say of a mineral field.
    fn minerals(&self, field: &Field, best: &BestRates) -> Option<FieldRate> {
        let rate = self.measured(field, best);
        if let Some(mined) = field.mined() {
            return Some(FieldRate::MineralsMined {
                per_minute: whole(mined),
                best: rate.map(|x| whole(x.best)),
            });
        }
        if !field.is_known {
            return None;
        }
        match rate {
            Some(rate) => Some(FieldRate::Minerals(ahead(rate.straight, rate.best))),
            None => best
                .is_being_measured(field.position)
                .then_some(FieldRate::Pending),
        }
    }

    /// What to say of a geyser or a gas building.
    fn gas(&self, field: &Field, best: &BestRates) -> Option<FieldRate> {
        if let Some(mined) = field.per_minute.gas.filter(|_| field.is_seen) {
            return Some(FieldRate::GasMined(whole(mined)));
        }
        if !field.is_known {
            return None;
        }
        let measured = best.bases().iter().filter_map(|x| x.race(self.race));
        let mut geysers = measured.flat_map(|x| &x.geysers);
        let geyser = geysers.find(|x| x.position == field.position)?;
        let rate = ahead(geyser.three_workers, geyser.four_workers);
        Some(FieldRate::Gas {
            three: rate.straight,
            four: rate.best,
        })
    }

    /// The mineral fields of `base` that are still there.
    fn minerals_of<'a>(&'a self, base: &'a MiningBase) -> impl Iterator<Item = &'a Field> {
        self.fields
            .iter()
            .filter(|x| x.is_minerals && base.minerals.contains(&x.position))
    }

    /// Whether `base` has more workers than mineral fields.
    fn is_crowded(&self, base: &MiningBase) -> bool {
        let workers: usize = self.minerals_of(base).map(|x| x.workers).sum();
        workers > self.minerals_of(base).count()
    }

    /// What to say of each base: what is brought to its town hall, or would be while nobody brings
    /// minerals there.
    fn bases(&self, best: &BestRates, is_known: impl Fn(MapPoint) -> bool) -> Vec<BaseView> {
        let mut views: Vec<_> = self
            .halls
            .iter()
            .map(|hall| BaseView {
                area: hall.area,
                minerals: hall
                    .per_minute
                    .minerals
                    .map(|x| BaseMinerals::Mined(whole(x))),
                gas: hall.per_minute.gas.map(whole),
            })
            .collect();
        for base in best.bases() {
            let Some(race) = base.race(self.race).filter(|_| is_known(base.town_hall)) else {
                continue;
            };
            let rates: Vec<_> = self
                .minerals_of(base)
                .filter_map(|field| {
                    let patch = race.patches.iter().find(|x| x.position == field.position)?;
                    patch.rate.as_ref()
                })
                .collect();
            if rates.is_empty() {
                continue;
            }
            let minerals = BaseMinerals::Ahead {
                workers: rates.len() as u32,
                rate: ahead(
                    rates.iter().map(|x| x.straight).sum(),
                    rates.iter().map(|x| x.best).sum(),
                ),
            };
            let hall = self
                .halls
                .iter()
                .position(|x| is_same_place(x.position, base.town_hall));
            match hall {
                Some(hall) => {
                    views[hall].minerals.get_or_insert(minerals);
                }
                None => views.push(BaseView {
                    area: hall_area(base.town_hall),
                    minerals: Some(minerals),
                    gas: None,
                }),
            }
        }
        views
    }

    /// Where to send the selected worker to its mineral field from, if that makes a difference.
    fn best_spots(&self, best: &BestRates) -> Option<BestSpotsView> {
        let field = self.selected?;
        let patches = &best.base_with_minerals(field)?.race(self.race)?.patches;
        let patch = patches.iter().find(|x| x.position == field)?;
        let rate = patch.rate.as_ref()?;
        Some(BestSpotsView {
            per_minute: ahead(rate.straight, rate.best).best?,
            spots: points(&rate.spots),
        })
    }

    /// When to press Return Cargo for the selected worker, if that gains enough.
    fn timed_return_view(&self, best: &BestRates) -> Option<TimedReturnView> {
        let selected = self.selected?;
        let field = self.fields.iter().find(|x| x.position == selected)?;
        let timed = self.timed_return(field, best)?;
        // Before the worker has its cargo the key does nothing.
        let (from, to) = timed.window;
        let (from, to) = (
            from.saturating_sub(self.input_delay),
            to.saturating_sub(self.input_delay),
        );
        Some(TimedReturnView {
            walk: points(&timed.walk),
            walk_alone: points(&timed.walk_alone),
            press_at: points(timed.walk.get(from as usize..=to as usize)?),
            press_after: (from as f32 * FRAME, to as f32 * FRAME),
        })
    }
}

fn points(points: &[MapPoint]) -> Vec<(i32, i32)> {
    points.iter().map(|&[x, y]| (x, y)).collect()
}

#[cfg(test)]
mod tests {
    use overlay_ui::sandbox::MeasureView;

    use super::*;
    use crate::app_messages::{
        GeyserMining, MiningMeasureState, PatchMining, RaceMining, SandboxMiningUpdate,
    };

    const HALL: MapPoint = [288, 208];
    const TOP: MapPoint = [96, 100];
    const BOTTOM: MapPoint = [96, 132];
    const GEYSER: MapPoint = [288, 80];
    const TERRAN: Option<AssignedRace> = Some(AssignedRace::Terran);

    fn field(position: MapPoint) -> Field {
        Field {
            position,
            area: [position[0], position[1], position[0], position[1]],
            is_minerals: position != GEYSER,
            is_seen: true,
            is_known: true,
            per_minute: PerMinute::default(),
            workers: 0,
            lone_worker: None,
        }
    }

    /// A field one worker of `race` brings `per_minute` from.
    fn mined(position: MapPoint, per_minute: f32, race: AssignedRace) -> Field {
        let is_gas = position == GEYSER;
        Field {
            per_minute: PerMinute {
                minerals: (!is_gas).then_some(per_minute),
                gas: is_gas.then_some(per_minute),
            },
            workers: 1,
            lone_worker: Some(race),
            ..field(position)
        }
    }

    /// A base with two mineral fields and a geyser, seen by a Terran player.
    fn scene() -> Scene {
        Scene {
            fields: [TOP, BOTTOM, GEYSER].map(field).to_vec(),
            race: TERRAN,
            input_delay: 6,
            ..Scene::default()
        }
    }

    /// Return Cargo bringing in `per_minute`, on a walk a pixel a frame.
    fn timed(per_minute: f32) -> TimedReturn {
        TimedReturn {
            per_minute,
            acts: 9,
            window: (7, 11),
            walk: (0..40).map(|x| [130 + x, 100]).collect(),
            walk_alone: (0..50).map(|x| [130 + x, 110]).collect(),
        }
    }

    fn base(is_measured: bool) -> MiningBase {
        let patch = |position, straight, best, spots, timed_return| PatchMining {
            position,
            rate: Some(PatchRate {
                straight,
                best,
                spots,
                timed_return,
            }),
        };
        let race = |by: f32| RaceMining {
            patches: vec![
                patch(
                    TOP,
                    57.3 + by,
                    65.1 + by,
                    vec![[200, 80], [208, 80]],
                    Some(timed(72.5 + by)),
                ),
                patch(BOTTOM, 64.6 + by, 65.4 + by, Vec::new(), None),
            ],
            geysers: vec![GeyserMining {
                position: GEYSER,
                three_workers: 246.2 + by,
                four_workers: 306.4 + by,
            }],
        };
        let races = [
            (AssignedRace::Terran, race(0.0)),
            (AssignedRace::Zerg, race(10.0)),
        ];
        MiningBase {
            town_hall: HALL,
            minerals: vec![TOP, BOTTOM],
            races: races.into_iter().filter(|_| is_measured).collect(),
            is_changed: false,
        }
    }

    /// What is known with `base` told of, and whether it is being measured.
    fn told(base: MiningBase, is_measuring: bool) -> BestRates {
        BestRates::told(SandboxMiningUpdate {
            request: 0,
            state: match is_measuring {
                true => MiningMeasureState::Measuring,
                false => MiningMeasureState::Incomplete,
            },
            finished_bases: 0,
            total_bases: 1,
            measuring: is_measuring.then_some(base.town_hall).into_iter().collect(),
            bases: vec![base],
            are_all_bases: true,
        })
    }

    fn view(scene: &Scene) -> MiningView {
        scene.view(&told(base(true), false), |_| true)
    }

    fn rates(view: &MiningView) -> Vec<FieldRate> {
        view.fields.iter().map(|x| x.rate).collect()
    }

    /// What each field gives with Return Cargo.
    fn with_return(view: &MiningView) -> Vec<Option<u32>> {
        view.fields.iter().map(|x| x.with_return).collect()
    }

    fn ahead_of(straight: u32, best: Option<u32>) -> FieldRate {
        FieldRate::Minerals(Ahead { straight, best })
    }

    fn live(per_minute: u32, best: Option<u32>) -> FieldRate {
        FieldRate::MineralsMined { per_minute, best }
    }

    const GAS_AHEAD: FieldRate = FieldRate::Gas {
        three: 246,
        four: Some(306),
    };

    #[test]
    fn what_was_measured_shows_until_workers_bring_something_in() {
        let mut scene = scene();
        assert_eq!(
            rates(&view(&scene)),
            [ahead_of(57, Some(65)), ahead_of(65, None), GAS_AHEAD]
        );
        scene.fields = vec![
            mined(TOP, 57.0, AssignedRace::Terran),
            field(BOTTOM),
            mined(GEYSER, 102.0, AssignedRace::Terran),
        ];
        assert_eq!(
            rates(&view(&scene)),
            [
                live(57, Some(65)),
                ahead_of(65, None),
                FieldRate::GasMined(102)
            ]
        );
    }

    #[test]
    fn rates_ahead_are_of_the_race_shown_and_live_ones_compare_with_the_workers_own() {
        let mut scene = scene();
        scene.race = Some(AssignedRace::Zerg);
        scene.fields[1] = mined(BOTTOM, 64.0, AssignedRace::Terran);
        assert_eq!(
            rates(&view(&scene))[..2],
            [ahead_of(67, Some(75)), live(64, Some(65))]
        );
        scene.race = Some(AssignedRace::Protoss);
        assert_eq!(rates(&view(&scene)), [live(64, Some(65))]);
    }

    #[test]
    fn a_shared_field_or_a_crowded_base_shows_only_what_is_brought_in() {
        let mut scene = scene();
        scene.fields[0] = Field {
            workers: 2,
            lone_worker: None,
            ..mined(TOP, 93.0, AssignedRace::Terran)
        };
        assert_eq!(
            rates(&view(&scene))[..2],
            [live(93, None), ahead_of(65, None)]
        );
        // Three workers on two fields.
        scene.fields[1] = mined(BOTTOM, 65.0, AssignedRace::Terran);
        assert_eq!(rates(&view(&scene))[..2], [live(93, None), live(65, None)]);
    }

    #[test]
    fn a_base_being_measured_says_so_on_its_mineral_fields() {
        let mut scene = scene();
        scene.fields[1] = mined(BOTTOM, 64.0, AssignedRace::Terran);
        let best = told(base(false), true);
        let view = scene.view(&best, |_| true);
        assert_eq!(rates(&view), [FieldRate::Pending, live(64, None)]);
        assert!(view.bases.is_empty());
        let running = MeasureView::Running {
            finished_bases: 0,
            total_bases: 1,
        };
        assert_eq!(view.measure, Some(running));

        let view = scene.view(&told(base(false), false), |_| true);
        assert_eq!(rates(&view), [live(64, None)]);
        assert_eq!(view.measure, Some(MeasureView::Offered));
    }

    #[test]
    fn what_the_person_doesnt_know_of_is_kept_from_them() {
        let mut scene = scene();
        scene.fields[0].is_seen = false;
        scene.fields[1] = Field {
            is_seen: false,
            is_known: false,
            ..mined(BOTTOM, 64.0, AssignedRace::Terran)
        };
        scene.fields[2] = Field {
            is_seen: false,
            ..mined(GEYSER, 102.0, AssignedRace::Terran)
        };
        let view = scene.view(&told(base(true), false), |_| false);
        assert_eq!(rates(&view), [ahead_of(57, Some(65)), GAS_AHEAD]);
        assert!(view.bases.is_empty());
    }

    const BASE_AHEAD: BaseMinerals = BaseMinerals::Ahead {
        workers: 2,
        rate: Ahead {
            straight: 122,
            best: Some(131),
        },
    };

    #[test]
    fn a_base_shows_what_it_would_get_until_minerals_are_brought_to_it() {
        let mut scene = scene();
        let bases = view(&scene).bases;
        let there = BaseView {
            area: [224, 160, 352, 256],
            minerals: Some(BASE_AHEAD),
            gas: None,
        };
        assert_eq!(bases, [there]);

        // A town hall that was built a tile off.
        let area = [256, 160, 384, 256];
        scene.halls = vec![Hall {
            position: [320, 208],
            area,
            per_minute: PerMinute {
                minerals: None,
                gas: Some(102.0),
            },
        }];
        let with_gas = BaseView {
            area,
            minerals: Some(BASE_AHEAD),
            gas: Some(102),
        };
        assert_eq!(view(&scene).bases, [with_gas]);

        scene.halls[0].per_minute.minerals = Some(119.6);
        let live = BaseView {
            minerals: Some(BaseMinerals::Mined(120)),
            ..with_gas
        };
        assert_eq!(view(&scene).bases, [live]);
    }

    #[test]
    fn a_mined_out_field_leaves_its_bases_total() {
        let mut scene = scene();
        scene.fields.remove(0);
        let left = BaseMinerals::Ahead {
            workers: 1,
            rate: Ahead {
                straight: 65,
                best: None,
            },
        };
        assert_eq!(view(&scene).bases[0].minerals, Some(left));
        scene.fields.remove(0);
        assert!(view(&scene).bases.is_empty());
    }

    #[test]
    fn the_selected_workers_best_spots_show_where_they_make_a_difference() {
        let mut scene = scene();
        assert_eq!(view(&scene).best_spots, None);
        scene.selected = Some(TOP);
        let best = view(&scene).best_spots.expect("the best spots");
        assert_eq!(best.per_minute, 65);
        assert_eq!(best.spots, [(200, 80), (208, 80)]);
        for elsewhere in [BOTTOM, GEYSER] {
            scene.selected = Some(elsewhere);
            assert_eq!(view(&scene).best_spots, None);
        }
        scene.selected = Some(TOP);
        assert_eq!(
            scene.view(&told(base(false), false), |_| true).best_spots,
            None
        );
    }

    #[test]
    fn return_cargo_shows_where_it_gains_for_the_race_the_rates_are_of() {
        let mut scene = scene();
        assert_eq!(with_return(&view(&scene)), [Some(73), None, None]);
        scene.race = Some(AssignedRace::Zerg);
        assert_eq!(with_return(&view(&scene)), [Some(83), None, None]);
        scene.fields[0] = mined(TOP, 57.0, AssignedRace::Terran);
        assert_eq!(with_return(&view(&scene)), [Some(73), None, None]);
        // Two workers share the field.
        scene.fields[0].lone_worker = None;
        assert_eq!(with_return(&view(&scene)), [None; 3]);
        // Three workers on two fields.
        scene.fields[0] = mined(TOP, 57.0, AssignedRace::Terran);
        scene.fields[1].workers = 2;
        assert!(with_return(&view(&scene)).iter().all(Option::is_none));
    }

    #[test]
    fn the_guide_marks_where_to_press_as_long_before_as_a_command_takes() {
        let mut scene = scene();
        scene.selected = Some(TOP);
        let guide = view(&scene).timed_return.expect("a guide");
        assert_eq!((guide.walk.len(), guide.walk_alone.len()), (40, 50));
        let press_at: Vec<_> = (131..=135).map(|x| (x, 100)).collect();
        assert_eq!(guide.press_at, press_at);
        assert_eq!(guide.press_after, (FRAME, 5.0 * FRAME));

        // With more input delay than there is time, from when the worker has its cargo.
        scene.input_delay = 8;
        let guide = view(&scene).timed_return.expect("a guide");
        assert_eq!(guide.press_at[0], (130, 100));
        assert_eq!(guide.press_after, (0.0, 3.0 * FRAME));
    }

    #[test]
    fn the_guide_shows_only_beside_what_it_gains() {
        let mut scene = scene();
        assert_eq!(view(&scene).timed_return, None);
        scene.selected = Some(BOTTOM);
        assert_eq!(view(&scene).timed_return, None);
        scene.selected = Some(TOP);
        assert!(view(&scene).timed_return.is_some());
        scene.fields[1].workers = 3;
        assert_eq!(view(&scene).timed_return, None);
    }
}
