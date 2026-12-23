//! What the sandbox's controls are told of the game, and what the game makes of what the player
//! asks of them: the overlay speaks in screen points and its own names for things, the sandbox's
//! powers in map pixels and the engine's.

use bw_dat::{TechId, UnitId, UpgradeId};
use egui::{Pos2, Rect, pos2};
use overlay_ui::sandbox::{
    AreaView, AttemptOutcome, AttemptView, Bars, BestView, Cheat, DraftGoalView, DraftGroupView,
    DraftLevelsView, DraftMomentView, DraftOrderView, DraftSideView, EndedView, EventView,
    GoalKind, GoalState, GoalView, GroupEditingView, GroupOrderKind, HeadlineKind, HintsSetting,
    LevelTier, LevelView, LevelsEdit, LevelsView, MarkView, Mode, MomentOutcome, MomentView,
    NEUTRAL_PLAYER, NewMark, OrderChoice, PlayerView, PreparingView, ReachedView,
    RecordingSideView, ReferenceStale, Research, ResearchState, RosterEntry, RunShown,
    RunSourceView, SandboxCommand, SandboxView, SaveFrom, ScenarioDraftView, ScenarioEdit,
    ScenarioMode, SelectionView, SessionCommand, SessionView, SideControl, SideEnd, SpawnRace,
    StateUnavailable, VisionSetting, WallView, research_views, spawn_units,
};

use super::{BwVars, MapView, production, stats};
use crate::app_messages::{GameSetupInfo, MapInfo};
use crate::bw_scr::game_stats::TimelineSubject;
use crate::bw_scr::sandbox::{
    self, AuthoringChange, AuthoringUnits, LevelChange, MapArea, OrderKind, PanelState, SPEEDS,
    SandboxAction, SelectGesture, SessionAsk, TimedOrderKind, cheat_flag, note_gesture,
};
use crate::sandbox_levels;
use crate::sandbox_scenario::{
    self, AttemptEvent, AttemptLevel, ControlledBy, HeadlineMetric, LevelsSetBy, MomentResult,
    RecordingEnd, Vision,
};

/// The view of a sandbox game the controls draw on `screen`, `researching` being the race whose
/// upgrades they list, if they list any.
pub(super) fn build_view(
    bw: &BwVars,
    state: &PanelState,
    setup: Option<&GameSetupInfo>,
    researching: Option<SpawnRace>,
    screen: Rect,
) -> SandboxView {
    let state_unavailable = if setup.is_some_and(GameSetupInfo::runs_eud_triggers) {
        Some(StateUnavailable::EudTriggers)
    } else {
        state
            .state
            .unavailable
            .as_ref()
            .map(|_| StateUnavailable::NotSupported)
    };
    let units = spawn_units(|unit_id| {
        let id = UnitId(unit_id);
        let placement = id.placement();
        (
            unit_name(bw, id),
            Some(production::unit_icon(id, bw)),
            (placement.width, placement.height),
            id.is_building(),
        )
    });
    let research = researching.map_or_else(Vec::new, |race| {
        research_views(race, |research| {
            let subject = match research {
                Research::Upgrade(id) => TimelineSubject::Upgrade(UpgradeId(u16::from(id))),
                Research::Tech(id) => TimelineSubject::Tech(TechId(u16::from(id))),
            };
            (
                production::timeline_name(subject, bw).unwrap_or_default(),
                production::timeline_icon(subject, bw),
            )
        })
    });
    let map_name = match setup.map(|setup| &setup.map) {
        Some(MapInfo::Game(map)) => map.name.clone(),
        _ => String::new(),
    };
    SandboxView {
        // A scenario played draws its own controls: one the game was started to play is a running
        // game to the rest, and one played from the setup is tried.
        mode: match state.mode {
            sandbox::Mode::Setup => Mode::Setup,
            sandbox::Mode::Run => Mode::Run,
            _ if state.session.as_ref().is_some_and(|x| x.from_builder) => Mode::Scenario,
            _ => Mode::Run,
        },
        demo: setup.is_some_and(GameSetupInfo::is_demo),
        clock: state.clock,
        edited: state.edited,
        paused: state.paused,
        speed: SPEEDS
            .iter()
            .position(|&speed| speed == state.speed)
            .unwrap_or(2),
        can_change_speed: state.can_change_speed,
        state_unavailable,
        cheats: cheat_switches(state),
        can_spawn: state.can_spawn,
        can_remove: state.can_kill,
        players: state
            .players
            .iter()
            .map(|player| PlayerView {
                id: player.id,
                name: stats::player_name(bw, player.id),
                color: stats::player_color(bw, player.id),
                race: player.race,
                you: player.you,
                ai_off: player.ai_off,
                minerals: player.minerals,
                gas: player.gas,
                research: research_state(bw, player.id),
            })
            .collect(),
        acting_as: state.acting_as,
        units,
        selection: selection(bw, state),
        map_name,
        points_per_pixel: points_per_pixel(bw.map_view, screen),
        research,
        scenario: state.scenario.clone(),
        session: state
            .session
            .as_ref()
            .map(|session| session_view(bw, session, screen)),
        scenario_draft: state
            .draft
            .as_ref()
            .map(|draft| draft_view(bw, draft, screen)),
        roster: state
            .roster
            .iter()
            .map(|&(owner, unit_type, count)| RosterEntry {
                owner,
                unit_type,
                name: unit_name(bw, UnitId(unit_type)),
                count,
            })
            .collect(),
        can_check_walls: state.can_check_walls,
        walls: state
            .walls
            .as_ref()
            .map(|gaps| gaps.iter().map(|gap| wall_view(bw, gap, screen)).collect()),
    }
}

/// A gap beside a building, moved from map pixels to the overlay's points on `screen`.
fn wall_view(bw: &BwVars, gap: &sandbox::WallGap, screen: Rect) -> WallView {
    let point = |(x, y): (i32, i32)| to_screen(bw.map_view, screen, x as f32, y as f32);
    WallView {
        from: point(gap.from),
        to: point(gap.to),
        fits: gap.fits.iter().map(|x| x.0).collect(),
        open: gap.open,
    }
}

/// What `player` has researched, and how far each upgrade can go.
fn research_state(bw: &BwVars, player: u8) -> ResearchState {
    let mut state = ResearchState::default();
    if player >= 8 {
        return state;
    }
    for (id, (level, most)) in state.levels.iter_mut().zip(&mut state.most).enumerate() {
        let upgrade = UpgradeId(id as u16);
        *level = bw.game.upgrade_level(player, upgrade);
        *most = bw.game.upgrade_max_level(player, upgrade);
    }
    for id in 0..TECHS {
        if bw.game.tech_researched(player, TechId(id)) {
            state.techs |= 1 << id;
        }
    }
    state
}

/// How many technologies the game has.
const TECHS: u16 = 44;

/// What is made of the scenario, as its pages show it, its areas moved from map
/// pixels to the overlay's points on `screen`.
fn draft_view(bw: &BwVars, draft: &sandbox::DraftPanel, screen: Rect) -> ScenarioDraftView {
    ScenarioDraftView {
        goals: draft
            .goals
            .iter()
            .map(|goal| DraftGoalView {
                kind: goal_kind(goal.kind),
                pass: goal.pass,
                owner: goal.owner,
                label: goal.label.clone(),
                amount: goal.amount,
                available: goal.available,
                area: goal.area,
            })
            .collect(),
        vision: match draft.vision {
            Vision::Fog => VisionSetting::Fog,
            Vision::Revealed => VisionSetting::Revealed,
        },
        seed: draft.seed,
        vary_luck: draft.vary_luck,
        areas: draft
            .areas
            .iter()
            .map(|area| AreaView {
                name: area.name.clone(),
                rect: Rect::from_two_pos(
                    to_screen(bw.map_view, screen, area.left as f32, area.top as f32),
                    to_screen(bw.map_view, screen, area.right as f32, area.bottom as f32),
                ),
            })
            .collect(),
        moments: draft
            .moments
            .iter()
            .map(|moment| DraftMomentView {
                frame: moment.frame,
                window: moment.window,
                caption: moment.caption.clone(),
                marks: moment
                    .marks
                    .iter()
                    .map(|mark| mark_view(bw, mark, screen))
                    .collect(),
            })
            .collect(),
        reference_frames: draft.reference_frames,
        reference_stale: ReferenceStale {
            position: draft.position_changed,
            goals: draft.goals_changed,
            opponents: draft.opponents_changed,
        },
        can_record: draft.can_record,
        recording: draft.recording.is_some(),
        recording_frames: draft.recording,
        sides: draft
            .sides
            .iter()
            .map(|side| DraftSideView {
                player: side.player,
                controlled_by: match side.controlled_by {
                    ControlledBy::HoldStill => SideControl::HoldStill,
                    ControlledBy::Recorded => SideControl::Recorded,
                    ControlledBy::Replay => SideControl::Replay,
                    ControlledBy::Rules => SideControl::Rules,
                },
                recording_frames: side.recording_frames,
                then: match side.then {
                    RecordingEnd::Stay => SideEnd::Stay,
                    RecordingEnd::AttackMoveTo { area } => SideEnd::AttackMoveTo(area as usize),
                    RecordingEnd::Hunt => SideEnd::Hunt,
                },
                groups: side
                    .groups
                    .iter()
                    .map(|group| group_view(bw, group, screen))
                    .collect(),
            })
            .collect(),
        can_replay: draft.can_replay,
        recording_sides: draft
            .recording_sides
            .iter()
            .map(|&(player, replacing)| RecordingSideView { player, replacing })
            .collect(),
        editing: editing_view(draft.editing, draft.selected_in_group),
        levels: draft_levels_view(draft),
    }
}

/// The group open, as the controls are told of it.
fn editing_view(editing: sandbox::RulesEditing, selected_in_group: u32) -> GroupEditingView {
    GroupEditingView {
        group: editing.group,
        cursor: editing.cursor,
        order: editing.order,
        selected_in_group,
    }
}

/// A group of a side's simple rules, its points moved from map pixels to the overlay's points on
/// `screen`.
fn group_view(bw: &BwVars, group: &sandbox::GroupPanel, screen: Rect) -> DraftGroupView {
    let point = |(x, y): (i32, i32)| to_screen(bw.map_view, screen, x as f32, y as f32);
    DraftGroupView {
        name: group.name.clone(),
        units: group.units,
        center: group.center.map(point),
        orders: group
            .orders
            .iter()
            .map(|order| order_view(order, point))
            .collect(),
        fight_back: group.fight_back,
        retreat: group.retreat.map(|(below, at)| (below, point(at))),
        chase: group.chase,
        repeat_every: group.repeat_every,
    }
}

fn order_view(order: &sandbox::OrderPanel, point: impl Fn((i32, i32)) -> Pos2) -> DraftOrderView {
    DraftOrderView {
        frame: order.frame,
        kind: match order.kind {
            TimedOrderKind::Move => GroupOrderKind::Move,
            TimedOrderKind::AttackMove => GroupOrderKind::AttackMove,
            TimedOrderKind::Patrol => GroupOrderKind::Patrol,
            TimedOrderKind::Hold => GroupOrderKind::Hold,
            TimedOrderKind::Stop => GroupOrderKind::Stop,
            TimedOrderKind::AttackUnit => GroupOrderKind::AttackUnit,
            TimedOrderKind::Gather => GroupOrderKind::Gather,
        },
        target: order.target.map(point),
    }
}

/// The overlay's kind for a goal.
fn goal_kind(kind: sandbox::GoalKind) -> GoalKind {
    use sandbox::GoalKind as Kind;
    match kind {
        Kind::Kill => GoalKind::Kill,
        Kind::Have => GoalKind::Have,
        Kind::Reach => GoalKind::Reach,
        Kind::Spot => GoalKind::Spot,
        Kind::Gather => GoalKind::Gather,
        Kind::Survive => GoalKind::Survive,
        Kind::LoseMoreThan => GoalKind::LoseMoreThan,
        Kind::EnemyEnters => GoalKind::EnemyEnters,
        Kind::TimeRunsOut => GoalKind::TimeRunsOut,
    }
}

/// How many seconds of game time `frames` are, at 42 ms a frame.
fn seconds(frames: u32) -> f32 {
    frames as f32 * 0.042
}

/// A goal of the scenario played, the counts of the goals of time in whole seconds.
fn goal_view(goal: &sandbox::GoalPanel) -> GoalView {
    let count = |frames: u32| match goal.kind {
        sandbox::GoalKind::Survive | sandbox::GoalKind::TimeRunsOut => seconds(frames) as u32,
        _ => frames,
    };
    GoalView {
        pass: goal.pass,
        kind: goal_kind(goal.kind),
        label: goal.label.clone(),
        value: count(goal.progress.value),
        target: count(goal.progress.target),
        state: match goal.progress.state {
            sandbox::GoalState::Pending => GoalState::Pending,
            sandbox::GoalState::Met => GoalState::Met,
            sandbox::GoalState::Failed => GoalState::Failed,
        },
    }
}

fn moment_outcome(result: MomentResult) -> MomentOutcome {
    match result {
        MomentResult::Done => MomentOutcome::Done,
        MomentResult::Missed => MomentOutcome::Missed,
        MomentResult::Shown => MomentOutcome::Shown,
    }
}

fn attempt_outcome(outcome: sandbox_scenario::AttemptOutcome) -> AttemptOutcome {
    match outcome {
        sandbox_scenario::AttemptOutcome::Passed => AttemptOutcome::Passed,
        sandbox_scenario::AttemptOutcome::Failed => AttemptOutcome::Failed,
        sandbox_scenario::AttemptOutcome::Stopped => AttemptOutcome::Stopped,
    }
}

fn event_view(event: &AttemptEvent) -> EventView {
    match *event {
        AttemptEvent::Met { frame, goal } => EventView::Met { frame, goal },
        AttemptEvent::Missed { frame, goal } => EventView::Missed { frame, goal },
        AttemptEvent::Tripped { frame, goal } => EventView::Tripped { frame, goal },
        AttemptEvent::Kill { frame, unit_type } => EventView::Kill { frame, unit_type },
        AttemptEvent::Loss { frame, unit_type } => EventView::Loss { frame, unit_type },
    }
}

fn ended_view(ended: &sandbox::EndedPanel) -> EndedView {
    EndedView {
        outcome: attempt_outcome(ended.outcome),
        frame: ended.frame,
        events: ended.events.iter().map(event_view).collect(),
        moments: ended.moments.iter().copied().map(moment_outcome).collect(),
        level: ended.level.map(reached_view),
        new_best: ended.new_best,
    }
}

fn headline_kind(metric: HeadlineMetric) -> HeadlineKind {
    match metric {
        HeadlineMetric::TimeTaken => HeadlineKind::TimeTaken,
        HeadlineMetric::ValueLost => HeadlineKind::ValueLost,
        HeadlineMetric::ValueKilled => HeadlineKind::ValueKilled,
        HeadlineMetric::Mined => HeadlineKind::Mined,
        HeadlineMetric::TimeSurvived => HeadlineKind::TimeSurvived,
    }
}

fn headline_metric(kind: HeadlineKind) -> HeadlineMetric {
    match kind {
        HeadlineKind::TimeTaken => HeadlineMetric::TimeTaken,
        HeadlineKind::ValueLost => HeadlineMetric::ValueLost,
        HeadlineKind::ValueKilled => HeadlineMetric::ValueKilled,
        HeadlineKind::Mined => HeadlineMetric::Mined,
        HeadlineKind::TimeSurvived => HeadlineMetric::TimeSurvived,
    }
}

fn level_tier_view(tier: sandbox_scenario::LevelTier) -> LevelTier {
    LevelTier::ALL[tier.index()]
}

fn level_tier(tier: LevelTier) -> sandbox_scenario::LevelTier {
    sandbox_scenario::LevelTier::ALL[tier as usize]
}

fn reached_view(level: AttemptLevel) -> ReachedView {
    ReachedView {
        value: level.value,
        level: LevelView {
            tier: level_tier_view(level.tier),
            mmr: level.mmr,
        },
    }
}

fn levels_view(levels: &sandbox::LevelsPanel) -> LevelsView {
    LevelsView {
        headline: headline_kind(levels.levels.headline),
        bars: Bars(levels.levels.bars.values()),
        set_by_author: levels.levels.set_by == LevelsSetBy::Author,
        run: levels.run.map(reached_view),
        best: levels.best.map(|best| BestView {
            headline: headline_kind(best.headline),
            reached: reached_view(AttemptLevel {
                value: best.value,
                tier: best.tier,
                mmr: best.mmr,
            }),
            earlier: best.earlier,
        }),
        value: levels.value,
        compared: levels.compared,
    }
}

fn draft_levels_view(draft: &sandbox::DraftPanel) -> Option<DraftLevelsView> {
    let levels = draft.levels?;
    Some(DraftLevelsView {
        headline: headline_kind(levels.headline),
        bars: Bars(levels.bars.values()),
        run: draft.run.map(|(value, source)| {
            let source = match source {
                sandbox::RunSource::Reference => RunSourceView::Reference,
                sandbox::RunSource::Try => RunSourceView::Try,
                sandbox::RunSource::Saved => RunSourceView::Saved,
            };
            (value, source)
        }),
        nominal: sandbox_levels::nominal_value(levels.headline),
        run_tier: level_tier_view(draft.run_tier),
    })
}

/// A change to the scenario's levels, as the authoring takes it.
fn levels_change(edit: LevelsEdit) -> LevelChange {
    match edit {
        LevelsEdit::SetHeadline(kind) => LevelChange::SetHeadline(kind.map(headline_metric)),
        LevelsEdit::SetRunTier(tier) => LevelChange::SetRunTier(level_tier(tier)),
        LevelsEdit::SetFromRun => LevelChange::SetFromRun,
        LevelsEdit::StepBar { index, delta } => LevelChange::StepBar { index, delta },
    }
}

fn attempt_view(attempt: &sandbox::AttemptSummary) -> AttemptView {
    AttemptView {
        outcome: attempt_outcome(attempt.outcome),
        frames: attempt.frames,
        moments: attempt
            .moments
            .iter()
            .copied()
            .map(moment_outcome)
            .collect(),
    }
}

/// A mark of the coaching, moved from map pixels to the overlay's points on `screen`.
fn mark_view(bw: &BwVars, mark: &sandbox::MarkPanel, screen: Rect) -> MarkView {
    let point = |(x, y): (i32, i32)| to_screen(bw.map_view, screen, x as f32, y as f32);
    let scale = points_per_pixel(bw.map_view, screen);
    match mark {
        sandbox::MarkPanel::Move { from, to } => MarkView::Move {
            from: from.map(point),
            to: point(*to),
            radius: MOVE_MARK_RADIUS * scale,
        },
        sandbox::MarkPanel::Ring { units } => MarkView::Ring {
            units: units
                .iter()
                .map(|&(x, y, reach)| (point((x, y)), (reach.max(8) + 6) as f32 * scale))
                .collect(),
        },
        sandbox::MarkPanel::Path { points } => MarkView::Path {
            points: points.iter().copied().map(point).collect(),
        },
        sandbox::MarkPanel::Key { text } => MarkView::Key { text: text.clone() },
    }
}

/// One moment of the coaching, its marks moved from map pixels to the overlay's points on
/// `screen`.
fn moment_view(bw: &BwVars, moment: &sandbox::MomentPanel, screen: Rect) -> MomentView {
    MomentView {
        frame: moment.frame,
        window: moment.window,
        caption: moment.caption.clone(),
        marks: moment
            .marks
            .iter()
            .map(|mark| mark_view(bw, mark, screen))
            .collect(),
        up: moment.up,
        hinted: moment.hinted,
        result: moment.result.map(moment_outcome),
    }
}

/// How many frames a new moment's hint stays up: two seconds.
const NEW_MOMENT_WINDOW: u32 = 48;

/// The radius of the circle a move mark ends in, in map pixels.
const MOVE_MARK_RADIUS: f32 = 96.0;

/// Everything told of the scenario played, its marks moved from map pixels to the overlay's points
/// on `screen`.
fn session_view(bw: &BwVars, session: &sandbox::SessionPanel, screen: Rect) -> SessionView {
    SessionView {
        mode: match session.mode {
            sandbox::Mode::Watch => ScenarioMode::Watch,
            sandbox::Mode::Try => ScenarioMode::Try,
            sandbox::Mode::Review => ScenarioMode::Review,
            sandbox::Mode::Setup | sandbox::Mode::Run | sandbox::Mode::Opening => {
                ScenarioMode::Opening
            }
        },
        from_builder: session.from_builder,
        preview: session.preview,
        has_reference: session.has_reference,
        reference_matches: session.reference_matches,
        shown: session.shown.map(|kind| match kind {
            sandbox::RunKind::Reference => RunShown::Reference,
            sandbox::RunKind::Attempt => RunShown::Attempt,
        }),
        frame: session.frame,
        run_frame: session.run_frame,
        run_frames: session.run_frames,
        held_at: session.held_at,
        moments: session
            .moments
            .iter()
            .map(|moment| moment_view(bw, moment, screen))
            .collect(),
        goals: session.goals.iter().map(goal_view).collect(),
        reference_goals: session
            .reference_goals
            .as_ref()
            .map(|goals| goals.iter().map(goal_view).collect()),
        attempt_goals: session
            .attempt_goals
            .as_ref()
            .map(|goals| goals.iter().map(goal_view).collect()),
        attempts: session.attempts,
        attempt_commands: session.attempt_commands,
        attempt_ended: session.attempt_ended.as_ref().map(ended_view),
        reference_ended: session.reference_ended.as_ref().map(ended_view),
        can_rewind: session.can_rewind,
        hints: match session.hints {
            sandbox::Hints::Always => HintsSetting::Always,
            sandbox::Hints::Fading => HintsSetting::Fading,
            sandbox::Hints::Off => HintsSetting::Off,
        },
        history: session.history.iter().map(attempt_view).collect(),
        follow: session.follow,
        preparing: session.following.as_ref().map(|x| PreparingView {
            frame: x.frame,
            frames: x.frames,
            waiting: x.waiting,
        }),
        levels: session.levels.as_ref().map(levels_view),
        cut: session
            .cut
            .as_ref()
            .map(|cut| overlay_ui::sandbox::CutView {
                you: race_view(cut.you),
                next: cut.next.map(race_view),
                from_replay: cut.from_replay,
                swapping: cut.swapping,
                unsaved: cut.unsaved,
                saving: cut.saving,
                saved_as: cut.saved_as.clone(),
            }),
    }
}

/// How the overlay shows a scenario player's race.
fn race_view(race: crate::sandbox_scenario::Race) -> overlay_ui::observer::RaceView {
    use crate::sandbox_scenario::Race;
    use overlay_ui::observer::RaceView;
    match race {
        Race::Zerg => RaceView::Zerg,
        Race::Terran => RaceView::Terran,
        Race::Protoss => RaceView::Protoss,
    }
}

/// What the game calls a unit, in the game's language.
fn unit_name(bw: &BwVars, id: UnitId) -> String {
    // SAFETY: The overlay is built in the game's draw, on its main thread.
    bw.stat_txt
        .and_then(|stat_txt| unsafe { stat_txt.unit_name(id) })
        .unwrap_or_default()
}

/// The units the local player has selected, as the panel shows them.
fn selection(bw: &BwVars, state: &PanelState) -> Option<SelectionView> {
    let units: Vec<_> = bw.client_selection.iter().flatten().copied().collect();
    let first = *units.first()?;
    let kind = first.id();
    let one_kind = units.iter().all(|unit| unit.id() == kind);
    // A mineral field or geyser has hit points and an order in name only.
    let is_resource = kind.is_resource_container() && first.player() == NEUTRAL_PLAYER;
    // Hit points are kept in 256ths; the game shows a unit with any fraction left as one more.
    let hit_points = units
        .iter()
        .map(|unit| (unit.hitpoints().max(0) as u32).div_ceil(256))
        .sum();
    let max_hit_points = match is_resource {
        true => 0,
        false => units
            .iter()
            .map(|unit| (unit.id().hitpoints().max(0) as u32) / 256)
            .sum(),
    };
    Some(SelectionView {
        count: units.len(),
        name: one_kind.then(|| unit_name(bw, kind)),
        icon: one_kind.then(|| production::unit_icon(kind, bw)),
        owner: first.player(),
        unit_type: one_kind.then_some(kind.0),
        hit_points,
        max_hit_points,
        order: state.selection_order.filter(|_| !is_resource),
    })
}

/// The cheats the controls offer, and whether each is on: every one the sandbox carries out itself,
/// and those it sets as cheat flags where the flags were found.
fn cheat_switches(state: &PanelState) -> Vec<(Cheat, bool)> {
    Cheat::ALL
        .into_iter()
        .filter_map(|cheat| match cheat_flag(cheat) {
            None => Some((cheat, state.map_revealed)),
            Some(bit) => state
                .has_cheat_flags
                .then_some((cheat, state.wanted_cheat_flags & bit != 0)),
        })
        .collect()
}

/// How many of the overlay's points one map pixel of `view` takes on `screen`. The game's view is
/// as wide as the screen and drawn at one scale both ways; it is only as tall as the part of the
/// screen above the console, so its height says nothing of the scale.
fn points_per_pixel(view: MapView, screen: Rect) -> f32 {
    screen.width() / view.width.max(1) as f32
}

/// Where the map pixel `(x, y)` is drawn on `screen`, in the overlay's points.
fn to_screen(view: MapView, screen: Rect, x: f32, y: f32) -> Pos2 {
    let scale = points_per_pixel(view, screen);
    pos2(
        screen.left() + (x - view.left as f32) * scale,
        screen.top() + (y - view.top as f32) * scale,
    )
}

/// The map pixel drawn at the screen point `point`.
fn to_map(view: MapView, screen: Rect, point: Pos2) -> (i32, i32) {
    let scale = points_per_pixel(view, screen);
    (
        (view.left as f32 + (point.x - screen.left()) / scale).round() as i32,
        (view.top as f32 + (point.y - screen.top()) / scale).round() as i32,
    )
}

/// How far a press has to move before its release to have drawn a box, in the overlay's points.
const BOX_MIN: f32 = 4.0;

/// The part of the map `rect` of `screen` shows.
fn map_area(view: MapView, screen: Rect, rect: Rect) -> MapArea {
    let (left, top) = to_map(view, screen, rect.min);
    let (right, bottom) = to_map(view, screen, rect.max);
    MapArea {
        left,
        top,
        right,
        bottom,
    }
}

/// Notes what a primary press the game takes on the map of a sandbox game asks of its selection:
/// every unit of the kind clicked on screen for a double click or a Ctrl+click (`same_kind`), or
/// just the unit clicked, unless the press turns into a box.
pub(super) fn game_pressed(view: MapView, screen: Rect, same_kind: bool) {
    note_gesture(same_kind.then(|| SelectGesture::SameKind(map_area(view, screen, screen))));
}

/// Notes the box the release of a primary press the game took at `from` drew, if it moved.
pub(super) fn game_released(view: MapView, screen: Rect, from: Pos2, to: Pos2) {
    if from.distance(to) >= BOX_MIN {
        let rect = Rect::from_two_pos(from, to);
        note_gesture(Some(SelectGesture::Box(map_area(view, screen, rect))));
    }
}

/// What the sandbox's powers are asked to do for `command`, with the screen the overlay is drawn
/// on being `screen`. `None` for a command that isn't one of theirs.
pub(super) fn action_for(
    command: SandboxCommand,
    bw: &BwVars,
    screen: Rect,
) -> Option<SandboxAction> {
    Some(match command {
        SandboxCommand::BackToSetup => SandboxAction::BackToSetup,
        SandboxCommand::Restart => SandboxAction::Restart,
        SandboxCommand::StartFromHere => SandboxAction::StartFromHere,
        SandboxCommand::SetPaused(paused) => SandboxAction::SetPaused(paused),
        SandboxCommand::CheckWalls(on) => SandboxAction::CheckWalls(on),
        SandboxCommand::StepFrame => SandboxAction::StepFrame,
        SandboxCommand::SetSpeed(index) => SandboxAction::SetSpeed(*SPEEDS.get(index)?),
        SandboxCommand::SaveScenario { as_new, from } => SandboxAction::SaveScenario {
            as_new,
            from: match from {
                SaveFrom::Start => sandbox::SaveFrom::Start,
                SaveFrom::Moment => sandbox::SaveFrom::Moment,
            },
        },
        SandboxCommand::SetCheat { cheat, on } => match cheat_flag(cheat) {
            Some(bit) => SandboxAction::SetCheatFlag { bit, on },
            None => SandboxAction::SetRevealMap(on),
        },
        SandboxCommand::SetResources {
            player,
            minerals,
            gas,
        } => SandboxAction::SetResources {
            player,
            minerals,
            gas,
        },
        SandboxCommand::SetResearch {
            player,
            research,
            level,
        } => match research {
            Research::Upgrade(id) => SandboxAction::SetUpgrade {
                player,
                upgrade: UpgradeId(u16::from(id)),
                level,
            },
            Research::Tech(id) => SandboxAction::SetTech {
                player,
                tech: TechId(u16::from(id)),
                researched: level > 0,
            },
        },
        SandboxCommand::Spawn {
            unit_id,
            owner,
            count,
            at,
        } => {
            let (x, y) = to_map(bw.map_view, screen, at);
            SandboxAction::SpawnUnits {
                unit_id: UnitId(unit_id),
                owner,
                count: u32::from(count),
                x,
                y,
            }
        }
        SandboxCommand::RemoveSelection => SandboxAction::KillSelection,
        SandboxCommand::SetSelectionHealth(percent) => {
            SandboxAction::SetSelectionHealth { percent }
        }
        SandboxCommand::EditScenario(edit) => {
            SandboxAction::Authoring(authoring_change(edit, bw, screen))
        }
        SandboxCommand::Record => SandboxAction::Record,
        SandboxCommand::Session(command) => SandboxAction::Session(session_ask(command)),
        SandboxCommand::Leave => return None,
    })
}

/// The change to the scenario being made that `edit` asks for, its screen points on `screen`
/// moved to map pixels.
fn authoring_change(edit: ScenarioEdit, bw: &BwVars, screen: Rect) -> AuthoringChange {
    let map = |at: Pos2| {
        let (x, y) = to_map(bw.map_view, screen, at);
        sandbox_scenario::Point { x, y }
    };
    match edit {
        ScenarioEdit::AddArea { rect, name } => {
            let (left, top) = to_map(bw.map_view, screen, rect.min);
            let (right, bottom) = to_map(bw.map_view, screen, rect.max);
            AuthoringChange::AddArea(sandbox_scenario::ScenarioArea {
                name,
                left,
                top,
                right,
                bottom,
            })
        }
        ScenarioEdit::RenameArea { area, name } => AuthoringChange::RenameArea { area, name },
        ScenarioEdit::RemoveArea(area) => AuthoringChange::RemoveArea(area),
        ScenarioEdit::AddMoment { frame } => {
            AuthoringChange::AddMoment(sandbox_scenario::ScenarioMoment {
                frame,
                window: NEW_MOMENT_WINDOW,
                caption: None,
                marks: Vec::new(),
            })
        }
        ScenarioEdit::SetMomentCaption { moment, caption } => {
            AuthoringChange::SetMomentCaption { moment, caption }
        }
        ScenarioEdit::SetMomentWindow { moment, frames } => {
            AuthoringChange::SetMomentWindow { moment, frames }
        }
        ScenarioEdit::AddMark { moment, mark } => AuthoringChange::AddMark {
            moment,
            mark: match mark {
                NewMark::Move { from, to } => sandbox_scenario::MomentMark::Move {
                    from: Some(map(from)),
                    to: map(to),
                },
                NewMark::Path { points } => sandbox_scenario::MomentMark::Path {
                    points: points.into_iter().map(map).collect(),
                },
                NewMark::Key { text } => sandbox_scenario::MomentMark::Key { text },
            },
        },
        ScenarioEdit::RemoveMark { moment, mark } => AuthoringChange::RemoveMark { moment, mark },
        ScenarioEdit::ToggleRingAt { moment, at } => AuthoringChange::ToggleRingAt {
            moment,
            at: to_map(bw.map_view, screen, at),
        },
        ScenarioEdit::Levels(edit) => AuthoringChange::Levels(levels_change(edit)),
        ScenarioEdit::AddGoal(goal) => AuthoringChange::AddGoal(goal),
        ScenarioEdit::SetGoalAmount { goal, amount } => {
            AuthoringChange::SetGoalAmount { goal, amount }
        }
        ScenarioEdit::RemoveGoal(goal) => AuthoringChange::RemoveGoal(goal),
        ScenarioEdit::RemoveMoment(moment) => AuthoringChange::RemoveMoment(moment),
        ScenarioEdit::SetVision(vision) => AuthoringChange::SetVision(match vision {
            VisionSetting::Fog => Vision::Fog,
            VisionSetting::Revealed => Vision::Revealed,
        }),
        ScenarioEdit::SetVaryLuck(on) => AuthoringChange::SetVaryLuck(on),
        ScenarioEdit::SetControlledBy {
            player,
            controlled_by,
        } => AuthoringChange::SetControlledBy {
            player,
            controlled_by: match controlled_by {
                SideControl::HoldStill => ControlledBy::HoldStill,
                SideControl::Recorded => ControlledBy::Recorded,
                SideControl::Replay => ControlledBy::Replay,
                SideControl::Rules => ControlledBy::Rules,
            },
        },
        ScenarioEdit::SetRecordingEnd { player, then } => AuthoringChange::SetRecordingEnd {
            player,
            then: match then {
                SideEnd::Stay => RecordingEnd::Stay,
                SideEnd::AttackMoveTo(area) => RecordingEnd::AttackMoveTo { area: area as u32 },
                SideEnd::Hunt => RecordingEnd::Hunt,
            },
        },
        ScenarioEdit::NewGroup { player } => AuthoringChange::NewGroup {
            player,
            units: AuthoringUnits::Selection,
        },
        ScenarioEdit::AddSelectedToGroup(group) => AuthoringChange::AddToGroup {
            group,
            units: AuthoringUnits::Selection,
        },
        ScenarioEdit::RemoveSelectedFromGroup(group) => AuthoringChange::RemoveFromGroup {
            group,
            units: AuthoringUnits::Selection,
        },
        ScenarioEdit::RenameGroup { group, name } => AuthoringChange::RenameGroup { group, name },
        ScenarioEdit::RemoveGroup(group) => AuthoringChange::RemoveGroup(group),
        ScenarioEdit::SetFightBack { group, on } => AuthoringChange::SetFightBack { group, on },
        ScenarioEdit::SetRetreat { group, below, at } => AuthoringChange::SetRetreat {
            group,
            below,
            at: at.map(|at| to_map(bw.map_view, screen, at)),
        },
        ScenarioEdit::SetChase { group, range } => AuthoringChange::SetChase { group, range },
        ScenarioEdit::SetRepeat { group, every } => AuthoringChange::SetRepeat { group, every },
        ScenarioEdit::OpenGroup(group) => AuthoringChange::OpenGroup(group),
        ScenarioEdit::SetOrderCursor(frame) => AuthoringChange::SetOrderCursor(frame),
        ScenarioEdit::SelectOrder(order) => AuthoringChange::SelectOrder(order),
        ScenarioEdit::SetOrderFrame {
            group,
            order,
            frame,
        } => AuthoringChange::SetOrderFrame {
            group,
            order,
            frame,
        },
        ScenarioEdit::SetOrderKind { group, order, kind } => AuthoringChange::SetOrderKind {
            group,
            order,
            kind: match kind {
                OrderChoice::Move => OrderKind::Move,
                OrderChoice::AttackMove => OrderKind::AttackMove,
                OrderChoice::Patrol => OrderKind::Patrol,
                OrderChoice::Hold => OrderKind::Hold,
                OrderChoice::Stop => OrderKind::Stop,
            },
        },
        ScenarioEdit::RemoveOrder { group, order } => AuthoringChange::RemoveOrder { group, order },
    }
}

fn session_ask(command: SessionCommand) -> SessionAsk {
    match command {
        SessionCommand::Watch => SessionAsk::Watch,
        SessionCommand::Try => SessionAsk::Try,
        SessionCommand::Continue => SessionAsk::Continue,
        SessionCommand::Rewind => SessionAsk::Rewind,
        SessionCommand::Stop => SessionAsk::Stop,
        SessionCommand::Seek(frame) => SessionAsk::Seek(frame),
        SessionCommand::Flip => SessionAsk::Flip,
        SessionCommand::TryFromHere => SessionAsk::TryFromHere,
        SessionCommand::SetHints(hints) => SessionAsk::SetHints(match hints {
            HintsSetting::Always => sandbox::Hints::Always,
            HintsSetting::Fading => sandbox::Hints::Fading,
            HintsSetting::Off => sandbox::Hints::Off,
        }),
        SessionCommand::Follow(on) => SessionAsk::Follow(on),
        SessionCommand::Leave => SessionAsk::Leave,
        SessionCommand::Preview => SessionAsk::Preview,
        SessionCommand::SetOpponent(from_replay) => SessionAsk::SetOpponent(from_replay),
        SessionCommand::SwapSides => SessionAsk::SwapSides,
        SessionCommand::Save => SessionAsk::SaveLaunched,
    }
}

#[cfg(test)]
mod tests {
    use egui::vec2;

    use super::*;
    use crate::app_messages::SandboxOptions;
    use crate::bw_scr::sandbox::StatePanel;
    use crate::bw_scr::sandbox::conditions::StartingConditions;

    /// The panel's state as a game starting with `options` has it once they are applied.
    fn starting_panel(options: SandboxOptions, has_cheat_flags: bool) -> PanelState {
        let (conditions, _) = StartingConditions::of(&options);
        PanelState {
            has_cheat_flags,
            wanted_cheat_flags: conditions.cheats.flags,
            can_spawn: true,
            can_kill: true,
            state: StatePanel::default(),
            map_revealed: conditions.cheats.reveal_map,
            speed: SPEEDS[2],
            can_change_speed: true,
            paused: true,
            mode: sandbox::Mode::Setup,
            clock: 0,
            edited: false,
            players: Vec::new(),
            acting_as: None,
            selection_order: None,
            scenario: Default::default(),
            session: None,
            draft: None,
            roster: Vec::new(),
            can_check_walls: true,
            walls: None,
        }
    }

    #[test]
    fn the_starting_cheats_show_as_on() {
        let options = SandboxOptions {
            cheats: vec![
                "revealMap".into(),
                "invincible".into(),
                "noTechRequirements".into(),
            ],
            ..SandboxOptions::default()
        };
        let switches = cheat_switches(&starting_panel(options, true));
        assert_eq!(
            switches,
            [
                (Cheat::RevealMap, true),
                (Cheat::Invincible, true),
                (Cheat::FastBuild, false),
                (Cheat::NoSupplyLimit, false),
                (Cheat::NoTechRequirements, true),
                (Cheat::UnlimitedEnergy, false),
            ]
        );
    }

    #[test]
    fn with_no_starting_cheats_every_switch_is_off() {
        let switches = cheat_switches(&starting_panel(SandboxOptions::default(), true));
        assert_eq!(switches.len(), Cheat::ALL.len());
        assert!(switches.iter().all(|&(_, on)| !on), "{switches:?}");
    }

    #[test]
    fn without_the_cheat_flags_only_the_reveal_is_offered() {
        let options = SandboxOptions {
            cheats: vec!["revealMap".into(), "fastBuild".into()],
            ..SandboxOptions::default()
        };
        let switches = cheat_switches(&starting_panel(options, false));
        assert_eq!(switches, [(Cheat::RevealMap, true)]);
    }

    #[test]
    fn a_screen_point_and_its_map_pixel_go_back_and_forth() {
        // A 1080p screen shows 853 map pixels across, and 383 down to the console's top.
        let view = MapView {
            left: 3136,
            top: 96,
            width: 853,
            height: 383,
        };
        let screen = Rect::from_min_size(pos2(0.0, 0.0), vec2(1920.0, 1080.0));
        assert_eq!(to_map(view, screen, pos2(0.0, 0.0)), (3136, 96));
        assert_eq!(to_map(view, screen, pos2(650.0, 480.0)), (3425, 309));
        let back = to_screen(view, screen, 3425.0, 309.0);
        assert!(
            (back.x - 650.0).abs() < 1.5 && (back.y - 480.0).abs() < 1.5,
            "{back:?}"
        );
    }
}
