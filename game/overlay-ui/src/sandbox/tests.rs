use egui::{Color32, Context, Event, Id, Modifiers, PointerButton, RawInput, Rect, pos2, vec2};

use super::*;
use crate::kit::pixels::{SIZE_PERCENTS, pixels_per_point};

fn context() -> Context {
    let ctx = Context::default();
    crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
    ctx
}

fn frame(ctx: &Context, ui: &mut SandboxUi, view: &SandboxView, size: Vec2) -> SandboxFrame {
    ctx.begin_pass(RawInput {
        screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), size)),
        ..Default::default()
    });
    let out = ui.frame(ctx, view, None);
    let mut pass = ctx.end_pass();
    let _ = ctx.tessellate(pass.shapes, ctx.pixels_per_point());
    pass.textures_delta.clear();
    out
}

fn player(id: u8, name: &str, you: bool) -> PlayerView {
    PlayerView {
        id,
        name: name.into(),
        color: Color32::RED,
        race: Some(SpawnRace::Zerg),
        you,
        ai_off: !you,
        minerals: 50,
        gas: 0,
    }
}

/// The busiest the bar gets: playing paused, a scenario with a long name.
fn busiest() -> (SandboxUi, SandboxView) {
    let view = SandboxView {
        mode: Mode::Play,
        paused: true,
        speed: 0,
        cheats: Cheat::ALL.iter().map(|&cheat| (cheat, true)).collect(),
        players: vec![player(0, "claude-2", true), player(1, "Computer", false)],
        acting_as: Some(0),
        units: vec![SpawnUnitView {
            unit_id: 37,
            name: "Zergling".into(),
            icon: None,
            footprint: (16, 16),
            is_building: false,
        }],
        map_name: "The Gardens".into(),
        scenario: ScenarioView {
            name: Some("The Gardens 2026-12-18 14:03 lings".into()),
            ..ScenarioView::default()
        },
        ..SandboxView::default()
    };
    (SandboxUi::default(), view)
}

/// Where the bar ends and where the band it stands in ends, on a screen of `size`.
fn bar_and_band(size: Vec2) -> (Rect, f32) {
    let ctx = context();
    let (mut ui, view) = busiest();
    // Two passes: an area is measured on its first and placed on its second.
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    let bar = ctx
        .memory(|memory| memory.area_rect(Id::new("sb_sandbox_bar")))
        .unwrap();
    let band_end = size.x - RESOURCES_WIDTH * size.y / 1080.0;
    (bar, band_end)
}

#[test]
fn the_busiest_bar_fits_its_band_at_1080p_with_its_names() {
    // The default size, and the one a point is a pixel at.
    for size_percent in [100, 90] {
        let pixels = vec2(1920.0, 1080.0);
        let size = pixels / pixels_per_point(pixels.x, pixels.y, size_percent);
        assert!(!BarLayout::for_screen(Rect::from_min_size(pos2(0.0, 0.0), size)).compact);
        let (bar, band_end) = bar_and_band(size);
        assert!(bar.left() >= BAND_START * size.y / 1080.0, "{bar:?}");
        assert!(bar.right() < band_end, "{bar:?} runs past {band_end}");
    }
}

#[test]
fn the_bar_keeps_off_the_network_chip_and_the_resources_at_every_size() {
    for pixels in [
        vec2(1280.0, 720.0),
        vec2(1280.0, 960.0),
        vec2(1920.0, 1080.0),
        vec2(2560.0, 1440.0),
    ] {
        for size_percent in SIZE_PERCENTS {
            let size = pixels / pixels_per_point(pixels.x, pixels.y, size_percent);
            let (bar, band_end) = bar_and_band(size);
            assert!(
                bar.left() >= BAND_START * size.y / 1080.0,
                "{pixels:?} at {size_percent}%: {bar:?}"
            );
            assert!(
                bar.right() < band_end,
                "{pixels:?} at {size_percent}%: {bar:?} runs past {band_end}"
            );
        }
    }
}

#[test]
fn the_busiest_bar_fits_its_band_at_720p_as_glyphs() {
    let size = vec2(1280.0, 720.0);
    assert!(BarLayout::for_screen(Rect::from_min_size(pos2(0.0, 0.0), size)).compact);
    let (bar, band_end) = bar_and_band(size);
    assert!(bar.right() < band_end, "{bar:?} runs past {band_end}");
}

#[test]
fn a_four_by_three_screen_gets_the_glyph_bar() {
    let screen = Rect::from_min_size(pos2(0.0, 0.0), vec2(1600.0, 1200.0));
    assert!(BarLayout::for_screen(screen).compact);
}

/// Where the rail and the inspector are when the game is edited on a screen of `size`.
fn edit_panels(size: Vec2) -> (Rect, Rect) {
    let ctx = context();
    let (mut ui, mut view) = busiest();
    view.mode = Mode::Edit;
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    let area = |id: &str| ctx.memory(|memory| memory.area_rect(Id::new(id))).unwrap();
    (area("sb_sandbox_rail"), area("sb_sandbox_inspector"))
}

#[test]
fn the_rail_stands_above_the_console_and_the_inspector_above_the_command_card() {
    for (size, console_top, command_card_top) in [
        (vec2(1920.0, 1080.0), 700.0, 733.0),
        (vec2(1280.0, 720.0), 466.0, 488.0),
    ] {
        let (rail, inspector) = edit_panels(size);
        assert!(rail.bottom() <= console_top, "{size:?}: {rail:?}");
        assert!(rail.left() >= 0.0);
        assert!(inspector.right() <= size.x, "{size:?}: {inspector:?}");
        assert!(
            inspector.top() >= 46.0 * size.y / 1080.0,
            "{size:?}: {inspector:?}"
        );
        assert!(
            inspector.bottom() <= command_card_top,
            "{size:?}: {inspector:?}"
        );
    }
}

#[test]
fn test_draws_neither_the_rail_nor_the_inspector() {
    let ctx = context();
    let (mut ui, view) = busiest();
    let size = vec2(1920.0, 1080.0);
    frame(&ctx, &mut ui, &view, size);
    let out = frame(&ctx, &mut ui, &view, size);
    assert_eq!(out.hit_rects.len(), 1, "only the bar");
}

#[test]
fn escape_lets_go_of_the_unit_then_the_tool() {
    let (_, mut view) = busiest();
    view.mode = Mode::Edit;
    let mut ui = SandboxUi::default();
    ui.remember(&view);
    ui.tool = Tool::Units;
    ui.palette.unit = Some(37);
    assert!(ui.escape());
    assert_eq!(ui.palette.unit, None);
    assert_eq!(ui.tool, Tool::Units);
    assert!(ui.escape());
    assert_eq!(ui.tool, Tool::Select);
    assert!(!ui.escape());
}

#[test]
fn hiding_lets_go_of_everything_and_draws_only_the_reminder() {
    let ctx = context();
    let (mut ui, mut view) = busiest();
    view.mode = Mode::Edit;
    ui.palette.unit = Some(37);
    ui.save_menu_open = true;
    ui.toggle_hidden();
    assert_eq!(ui.palette.unit, None);
    assert!(!ui.save_menu_open);
    let out = frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    assert_eq!(out.hit_rects.len(), 1);
    assert!(out.commands.is_empty());
}

#[test]
fn keys_between_frames_go_out_with_the_next_frame() {
    let ctx = context();
    let (mut ui, mut view) = busiest();
    view.paused = false;
    frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    ui.toggle_paused();
    assert!(!ui.remove_selection(), "Delete erases only while editing");
    let out = frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    assert_eq!(out.commands, [SandboxCommand::SetPaused(true)]);
    assert!(
        frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0))
            .commands
            .is_empty()
    );
}

#[test]
fn an_edited_game_takes_delete_but_not_pause() {
    let ctx = context();
    let (mut ui, mut view) = busiest();
    view.mode = Mode::Edit;
    frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    ui.toggle_paused();
    assert!(ui.remove_selection());
    let out = frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    assert_eq!(out.commands, [SandboxCommand::RemoveSelection]);
}

#[test]
fn placing_ends_with_the_power_it_needs() {
    let (mut ui, mut view) = busiest();
    view.mode = Mode::Edit;
    ui.tool = Tool::Units;
    ui.palette.unit = Some(37);
    view.can_spawn = false;
    ui.remember(&view);
    assert_eq!(ui.palette.unit, None);
}

/// Runs one frame of `view` that takes `events`.
fn frame_with(
    ctx: &Context,
    ui: &mut SandboxUi,
    view: &SandboxView,
    size: Vec2,
    events: Vec<Event>,
) -> SandboxFrame {
    ctx.begin_pass(RawInput {
        screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), size)),
        events,
        ..Default::default()
    });
    let out = ui.frame(ctx, view, None);
    let mut pass = ctx.end_pass();
    let _ = ctx.tessellate(pass.shapes, ctx.pixels_per_point());
    pass.textures_delta.clear();
    out
}

/// A Zergling in hand in Edit on a drawn 1080p screen, with the pointer at `at`.
fn placing_at(at: egui::Pos2) -> (Context, SandboxUi, SandboxView) {
    let ctx = context();
    let (mut ui, mut view) = busiest();
    view.mode = Mode::Edit;
    view.can_spawn = true;
    ui.tool = Tool::Units;
    ui.palette.unit = Some(37);
    for _ in 0..2 {
        frame_with(&ctx, &mut ui, &view, SCREEN, vec![Event::PointerMoved(at)]);
    }
    (ctx, ui, view)
}

const SCREEN: Vec2 = vec2(1920.0, 1080.0);

fn button(at: egui::Pos2, button: PointerButton, pressed: bool) -> Event {
    Event::PointerButton {
        pos: at,
        button,
        pressed,
        modifiers: Modifiers::NONE,
    }
}

fn wheel(notches: f32, modifiers: Modifiers) -> Event {
    Event::MouseWheel {
        unit: MouseWheelUnit::Point,
        delta: vec2(0.0, notches * WHEEL_NOTCH),
        phase: egui::TouchPhase::Move,
        modifiers,
    }
}

#[test]
fn every_press_places_however_fast_and_far_the_pointer_moves() {
    let spots: Vec<egui::Pos2> = (0..8)
        .map(|index| pos2(500.0 + index as f32 * 60.0, 300.0))
        .collect();
    let (ctx, mut ui, view) = placing_at(spots[0]);
    let mut placed = Vec::new();
    // Two presses to a frame, each let go of well away from where it was made.
    for pair in spots.chunks(2) {
        let events = pair
            .iter()
            .flat_map(|&at| {
                let away = at + vec2(25.0, 10.0);
                [
                    Event::PointerMoved(at),
                    button(at, PointerButton::Primary, true),
                    Event::PointerMoved(away),
                    button(away, PointerButton::Primary, false),
                ]
            })
            .collect();
        placed.extend(frame_with(&ctx, &mut ui, &view, SCREEN, events).commands);
    }
    let expected: Vec<SandboxCommand> = spots
        .iter()
        .map(|&at| SandboxCommand::Spawn {
            unit_id: 37,
            owner: 0,
            count: 1,
            at,
        })
        .collect();
    assert_eq!(placed, expected);
    assert_eq!(ui.palette.unit, Some(37), "still in hand");
}

#[test]
fn a_press_on_a_panel_places_nothing_and_a_right_press_lets_go_of_the_unit() {
    let on_map = pos2(700.0, 300.0);
    let (ctx, mut ui, view) = placing_at(on_map);
    let on_bar = area(&ctx, "sb_sandbox_bar").expect("the bar").center();
    let events = vec![
        Event::PointerMoved(on_bar),
        button(on_bar, PointerButton::Primary, true),
    ];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert_eq!(out.commands, []);
    let events = vec![
        button(on_bar, PointerButton::Primary, false),
        Event::PointerMoved(on_map),
        button(on_map, PointerButton::Secondary, true),
    ];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert_eq!(out.commands, []);
    assert_eq!(ui.palette.unit, None);
}

#[test]
fn the_wheel_over_the_map_steps_the_count_of_the_unit_in_hand() {
    let at = pos2(700.0, 300.0);
    let (ctx, mut ui, view) = placing_at(at);
    let mut turn = |notches: f32, modifiers| {
        let events = vec![wheel(notches, modifiers)];
        let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
        assert!(out.wheel_rects.iter().any(|x| x.contains(at)));
        ui.palette.count()
    };
    assert_eq!(turn(1.0, Modifiers::NONE), 2);
    assert_eq!(turn(2.0, Modifiers::NONE), 4);
    assert_eq!(turn(1.0, Modifiers::CTRL), 5);
    assert_eq!(turn(1.0, Modifiers::SHIFT), 6);
    assert_eq!(turn(-3.0, Modifiers::NONE), 3);
    // A wheel that turns by parts of a notch steps once they make a whole one.
    assert_eq!(turn(0.5, Modifiers::NONE), 3);
    assert_eq!(turn(0.5, Modifiers::NONE), 4);
    assert_eq!(turn(-20.0, Modifiers::NONE), 1);
    assert_eq!(turn(20.0, Modifiers::NONE), 24);
}

#[test]
fn the_wheel_over_the_map_is_the_games_with_nothing_in_hand() {
    let at = pos2(700.0, 300.0);
    let (ctx, mut ui, view) = placing_at(at);
    ui.palette.unit = None;
    let events = vec![wheel(1.0, Modifiers::NONE)];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert_eq!(ui.palette.count(), 1);
    assert!(!out.wheel_rects.iter().any(|x| x.contains(at)));
}

#[test]
fn the_wheel_over_the_count_row_steps_it() {
    let (ctx, mut ui, view) = placing_at(pos2(700.0, 300.0));
    ui.palette.unit = None;
    let at = widget(&ctx, Id::new("sb_sandbox_count"));
    let events = vec![Event::PointerMoved(at)];
    frame_with(&ctx, &mut ui, &view, SCREEN, events);
    let events = vec![wheel(1.0, Modifiers::NONE)];
    frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert_eq!(ui.palette.count(), 2);
}

#[test]
fn switching_mode_lets_go_of_the_unit_being_placed() {
    let (mut ui, _) = busiest();
    ui.tool = Tool::Units;
    ui.palette.unit = Some(37);
    ui.issue(SandboxCommand::SetMode(Mode::Play));
    assert_eq!(ui.palette.unit, None);
    assert_eq!(ui.pending, [SandboxCommand::SetMode(Mode::Play)]);
}

#[test]
fn the_palette_places_for_the_person_until_another_owner_is_picked() {
    let (_, view) = busiest();
    let mut palette = Palette::default();
    assert_eq!(palette.owner(&view), 0);
    assert_eq!(palette.race(&view), SpawnRace::Zerg);
    palette.owner = Some(NEUTRAL_PLAYER);
    assert_eq!(palette.owner(&view), NEUTRAL_PLAYER);
    palette.owner = Some(5);
    assert_eq!(palette.owner(&view), 0, "a player not in the game");
}

#[test]
fn picking_an_owner_keeps_the_race_listed() {
    let (_, view) = busiest();
    let mut palette = Palette::default();
    assert_eq!(palette.race(&view), SpawnRace::Zerg);
    let mut view = view;
    let computer = view.players.iter_mut().find(|x| !x.you).unwrap();
    computer.race = Some(SpawnRace::Terran);
    let computer = computer.id;
    palette.pick_owner(computer, &view);
    assert_eq!(palette.owner(&view), computer);
    assert_eq!(palette.race(&view), SpawnRace::Zerg);
    palette.race = Some(SpawnRace::Protoss);
    palette.pick_owner(NEUTRAL_PLAYER, &view);
    assert_eq!(palette.race(&view), SpawnRace::Protoss);
}

#[test]
fn the_palette_remembers_the_units_placed_last_once_each() {
    let mut palette = Palette::default();
    for unit in [37, 38, 37, 1, 2, 3, 5, 7, 8] {
        palette.note_placed(unit);
    }
    assert_eq!(palette.recent, [8, 7, 5, 3, 2, 1]);
}

#[test]
fn resource_amounts_are_grouped_by_thousands() {
    assert_eq!(thousands(1_000), "1,000");
    assert_eq!(thousands(10_000), "10,000");
    assert_eq!(thousands(999), "999");
}

#[test]
fn every_spawnable_unit_is_listed_once() {
    let mut ids: Vec<u16> = spawn_units(|_| (String::new(), None, (16, 16), false))
        .iter()
        .map(|unit| unit.unit_id)
        .collect();
    let count = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), count);
    for race in SpawnRace::ALL {
        for buildings in [false, true] {
            assert!(roster(race, buildings).len() <= inspector::TILE_COLUMNS * 3);
        }
    }
}

#[test]
fn a_race_word_every_unit_shares_is_left_off() {
    let units = spawn_units(|id| {
        let race = match id {
            0..=34 | 58 | 106..=125 => "Terran",
            37..=47 | 62 | 103 | 131..=144 => "Zerg",
            _ => "Protoss",
        };
        (format!("{race} Unit {id}"), None, (16, 16), false)
    });
    assert!(units.iter().all(|unit| unit.name.starts_with("Unit ")));
}

#[test]
fn names_that_share_no_word_are_kept_whole() {
    assert_eq!(
        shared_first_word(["Marine", "Terran Ghost"].into_iter()),
        None
    );
    assert_eq!(shared_first_word(["Zerg Drone", "Zerg "].into_iter()), None);
    assert_eq!(
        shared_first_word(["Zerg Drone", "Zerg Lurker"].into_iter()),
        Some(4)
    );
}

#[test]
fn a_scenario_save_puts_up_its_notice_once() {
    let ctx = context();
    let mut ui = SandboxUi::default();
    let mut view = SandboxView::default();
    let size = vec2(1920.0, 1080.0);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.toast.is_none());
    view.scenario.last_save = Some(ScenarioSaveView {
        seq: 1,
        result: Ok(ScenarioSaved {
            name: "The Gardens 2026-12-18 14:03".into(),
            simplified: vec![],
        }),
    });
    frame(&ctx, &mut ui, &view, size);
    assert_eq!(
        ui.toast.as_ref().map(|x| x.text.as_str()),
        Some("Saved “The Gardens 2026-12-18 14:03”")
    );
    ui.toast = None;
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.toast.is_none(), "the same save's notice is put up once");
}

#[test]
fn a_scenario_save_counts_what_it_simplified() {
    let save = ScenarioSaveView {
        seq: 2,
        result: Ok(ScenarioSaved {
            name: "Mutas".into(),
            simplified: vec![
                (SimplifiedState::Constructing, 2),
                (SimplifiedState::Hallucination, 1),
            ],
        }),
    };
    assert_eq!(
        scenario_saved_text(&save),
        "Saved “Mutas”\n3 units were saved without their state: 2 under construction, 1 \
         hallucination."
    );
    let one = ScenarioSaveView {
        seq: 3,
        result: Ok(ScenarioSaved {
            name: "Mutas".into(),
            simplified: vec![(SimplifiedState::Constructing, 1)],
        }),
    };
    assert_eq!(
        scenario_saved_text(&one),
        "Saved “Mutas”\n1 unit was saved without its state: 1 under construction."
    );
    let failed = ScenarioSaveView {
        seq: 4,
        result: Err(ScenarioSaveFailure::Failed),
    };
    assert_eq!(scenario_saved_text(&failed), "Couldn't save the scenario");
    let not_yours = ScenarioSaveView {
        seq: 5,
        result: Err(ScenarioSaveFailure::NotYours),
    };
    assert_eq!(
        scenario_saved_text(&not_yours),
        "This scenario is someone else's, so it can't be saved over.\nSave as new to keep a copy \
         of your own."
    );
}

#[test]
fn playing_a_map_that_cant_go_back_says_so() {
    let (mut ui, mut view) = busiest();
    view.mode = Mode::Edit;
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    ui.remember(&view);
    ui.issue(SandboxCommand::SetMode(Mode::Play));
    assert!(ui.toast.is_some());
    let (mut ui, mut view) = busiest();
    view.mode = Mode::Edit;
    ui.remember(&view);
    ui.issue(SandboxCommand::SetMode(Mode::Play));
    assert!(ui.toast.is_none());
}

/// Whether the bar's chip of `icon` is drawn for `view`, and the commands a click on it asks for.
fn click_chip(view: &SandboxView, icon: Icon) -> Option<Vec<SandboxCommand>> {
    let size = vec2(1920.0, 1080.0);
    let id = Id::new(("sb_sandbox_chip", icon));
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, view, size);
    frame(&ctx, &mut ui, view, size);
    ctx.read_response(id)?;
    let mut ui = SandboxUi::default();
    Some(click(view, &mut ui, size, |ctx| widget(ctx, id)))
}

#[test]
fn edit_from_here_edits_the_moment_play_has_reached() {
    let (_, view) = busiest();
    assert_eq!(
        click_chip(&view, Icon::Edit),
        Some(vec![SandboxCommand::EditFromHere])
    );

    // It lets go of what was in hand, as going to Edit does.
    let (mut ui, _) = busiest();
    ui.palette.unit = Some(37);
    ui.issue(SandboxCommand::EditFromHere);
    assert_eq!(ui.palette.unit, None);
    assert_eq!(ui.pending, [SandboxCommand::EditFromHere]);
}

#[test]
fn play_restarts_from_its_chip_and_its_key() {
    let (_, view) = busiest();
    assert_eq!(
        click_chip(&view, Icon::Restart),
        Some(vec![SandboxCommand::RestartPlay])
    );
    let (taken, out) = keyed(&view, &[(egui::Key::F5, Modifiers::NONE)]);
    assert_eq!(taken, [true]);
    assert_eq!(out.commands, [SandboxCommand::RestartPlay]);

    let mut editing = view;
    editing.mode = Mode::Edit;
    assert_eq!(click_chip(&editing, Icon::Restart), None);
    let (taken, _) = keyed(&editing, &[(egui::Key::F5, Modifiers::NONE)]);
    assert_eq!(taken, [false]);
}

#[test]
fn a_map_that_cant_go_back_neither_restarts_nor_edits_from_here() {
    let (_, mut view) = busiest();
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert_eq!(click_chip(&view, Icon::Restart), Some(vec![]), "disabled");
    assert_eq!(click_chip(&view, Icon::Edit), None);
    let (taken, _) = keyed(&view, &[(egui::Key::F5, Modifiers::NONE)]);
    assert_eq!(taken, [false]);
}

#[test]
fn a_take_being_recorded_has_neither_restart_nor_edit_from_here() {
    let (_, mut view) = busiest();
    view.scenario_draft = Some(ScenarioDraftView {
        recording: true,
        ..draft()
    });
    assert_eq!(click_chip(&view, Icon::Restart), None);
    assert_eq!(click_chip(&view, Icon::Edit), None);
    let (taken, out) = keyed(&view, &[(egui::Key::F5, Modifiers::NONE)]);
    assert_eq!(taken, [false]);
    assert_eq!(out.commands, []);
}

fn session_goal(pass: bool, kind: GoalKind, label: &str, value: u32, target: u32) -> GoalView {
    GoalView {
        pass,
        kind,
        label: Some(label.into()),
        value,
        target,
        state: GoalState::Pending,
    }
}

/// A scenario as played in `mode`: a long name, three goals, two moments, and in Review the
/// result of a failed twelfth attempt.
fn session_view(mode: ScenarioMode) -> SandboxView {
    let goals = vec![
        session_goal(true, GoalKind::Kill, "Marines", 3, 8),
        session_goal(false, GoalKind::LoseMoreThan, "Mutalisks", 1, 2),
        session_goal(true, GoalKind::Survive, "Time", 75, 120),
    ];
    let moment = |frame, caption: &str, marks| MomentView {
        frame,
        window: 48,
        caption: Some(caption.into()),
        marks,
        up: true,
        hinted: true,
        result: None,
    };
    let ended = EndedView {
        outcome: AttemptOutcome::Failed,
        frame: 400,
        events: vec![
            EventView::Kill {
                frame: 120,
                unit_type: 0,
            },
            EventView::Tripped {
                frame: 400,
                goal: 0,
            },
        ],
        moments: vec![MomentOutcome::Done, MomentOutcome::Missed],
        level: None,
        new_best: false,
    };
    let mut view = busiest().1;
    view.paused = mode != ScenarioMode::Try;
    view.scenario.name = Some("Muta micro vs marines at the natural".into());
    view.session = Some(SessionView {
        mode,
        has_reference: true,
        reference_matches: true,
        shown: match mode {
            ScenarioMode::Opening => None,
            ScenarioMode::Watch => Some(RunShown::Reference),
            ScenarioMode::Try | ScenarioMode::Review => Some(RunShown::Attempt),
        },
        run_frame: match mode {
            ScenarioMode::Review => 400,
            _ => 0,
        },
        run_frames: match mode {
            ScenarioMode::Watch => Some(571),
            ScenarioMode::Review => Some(400),
            _ => None,
        },
        held_at: (mode == ScenarioMode::Watch).then_some(0),
        moments: vec![
            moment(
                0,
                "Attack-move past the north edge of the Marines",
                vec![
                    MarkView::Move {
                        from: Some(pos2(1400.0, 500.0)),
                        to: pos2(1200.0, 380.0),
                        radius: 60.0,
                    },
                    MarkView::Key { text: "A".into() },
                ],
            ),
            moment(
                96,
                "Only the top row of Marines can reach you here",
                vec![MarkView::Ring {
                    units: vec![(pos2(1150.0, 395.0), 14.0), (pos2(1190.0, 392.0), 14.0)],
                }],
            ),
        ],
        goals,
        reference_goals: (mode == ScenarioMode::Review).then(Vec::new),
        attempts: 12,
        attempt_ended: (mode == ScenarioMode::Review).then_some(ended),
        can_rewind: mode == ScenarioMode::Try,
        history: (1..=12)
            .map(|attempt| AttemptView {
                outcome: match attempt % 3 {
                    0 => AttemptOutcome::Passed,
                    1 => AttemptOutcome::Failed,
                    _ => AttemptOutcome::Stopped,
                },
                frames: 300 + attempt * 10,
                moments: Vec::new(),
            })
            .collect(),
        ..SessionView::default()
    });
    view
}

const MODES: [ScenarioMode; 4] = [
    ScenarioMode::Opening,
    ScenarioMode::Watch,
    ScenarioMode::Try,
    ScenarioMode::Review,
];

/// Draws `view` twice on a screen of `size`, and returns the second frame and where `id`'s area
/// is.
fn drawn(view: &SandboxView, size: Vec2, ids: &[&str]) -> (SandboxFrame, Vec<Option<Rect>>) {
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, view, size);
    let out = frame(&ctx, &mut ui, view, size);
    let rects = ids
        .iter()
        .map(|id| ctx.memory(|memory| memory.area_rect(Id::new(*id))))
        .collect();
    (out, rects)
}

#[test]
fn the_scenario_bar_fits_the_band_in_every_mode_at_1080p_and_720p() {
    for mode in MODES {
        for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
            let mut view = session_view(mode);
            view.session.as_mut().unwrap().from_builder = true;
            let (_, rects) = drawn(&view, size, &["sb_scenario_bar", "sb_scenario_timeline"]);
            let bar = rects[0].unwrap();
            let band_end = size.x - RESOURCES_WIDTH * size.y / 1080.0;
            assert!(
                bar.right() <= band_end,
                "{mode:?} {size:?}: {bar:?} past {band_end}"
            );
            assert!(bar.left() >= BAND_START * size.y / 1080.0);
            if let Some(timeline) = rects[1] {
                assert!(
                    timeline.right() <= band_end,
                    "{mode:?} {size:?}: {timeline:?}"
                );
                assert!(timeline.top() >= bar.bottom(), "{mode:?} {size:?}");
            }
        }
    }
}

#[test]
fn watching_and_reviewing_hang_a_timeline_under_the_bar_and_trying_does_not() {
    for mode in MODES {
        let (_, rects) = drawn(
            &session_view(mode),
            vec2(1920.0, 1080.0),
            &["sb_scenario_timeline"],
        );
        let expected = matches!(mode, ScenarioMode::Watch | ScenarioMode::Review);
        assert_eq!(rects[0].is_some(), expected, "{mode:?}");
    }
}

#[test]
fn the_scenario_surfaces_draw_a_goal_of_every_kind() {
    let kinds = [
        GoalKind::Kill,
        GoalKind::Have,
        GoalKind::Reach,
        GoalKind::Spot,
        GoalKind::Gather,
        GoalKind::Survive,
        GoalKind::LoseMoreThan,
        GoalKind::EnemyEnters,
        GoalKind::TimeRunsOut,
    ];
    for mode in MODES {
        let mut view = session_view(mode);
        let session = view.session.as_mut().unwrap();
        session.goals = kinds
            .iter()
            .map(|&kind| session_goal(!kind.is_time(), kind, "Marines", 1, 4))
            .collect();
        session.reference_goals = (mode == ScenarioMode::Review).then(|| session.goals.clone());
        drawn(&view, vec2(1920.0, 1080.0), &[]);
    }
}

#[test]
fn a_played_scenario_draws_none_of_the_builders_controls() {
    for mode in MODES {
        let (_, rects) = drawn(
            &session_view(mode),
            vec2(1920.0, 1080.0),
            &["sb_sandbox_bar"],
        );
        assert!(rects[0].is_none(), "{mode:?}");
    }
}

#[test]
fn the_opening_and_the_result_stand_in_the_world_clear_of_the_console_and_the_goals() {
    // Also while the reference run is got ready, with watching asked for and waiting on it.
    let preparing = [
        None,
        Some(PreparingView {
            frame: 1200,
            frames: 2880,
            waiting: true,
        }),
    ];
    for (mode, id) in [
        (ScenarioMode::Opening, "sb_scenario_opening"),
        (ScenarioMode::Review, "sb_scenario_result"),
    ] {
        for (size, preparing) in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)]
            .into_iter()
            .flat_map(|size| preparing.map(|x| (size, x)))
        {
            let mut view = session_view(mode);
            if let Some(session) = view.session.as_mut() {
                session.preparing = preparing;
            }
            let (out, rects) = drawn(
                &view,
                size,
                &[
                    id,
                    "sb_scenario_bar",
                    "sb_scenario_goals",
                    "sb_scenario_keys",
                ],
            );
            let card = rects[0].unwrap();
            let console_top = size.y * CONSOLE_TOP;
            assert!(card.bottom() < console_top, "{mode:?} {size:?}: {card:?}");
            assert!(card.top() > rects[1].unwrap().bottom(), "{mode:?} {size:?}");
            if let Some(goals) = rects[2] {
                assert!(
                    !card.intersects(goals),
                    "{mode:?} {size:?}: {card:?} on {goals:?}"
                );
            }
            assert!(
                (card.center().x - size.x * 0.5).abs() < 1.0,
                "{mode:?} {size:?}"
            );
            assert!(
                rects[3].is_none(),
                "the strip of keys stays away from {mode:?}"
            );
            assert!(out.hit_rects.contains(&card));
        }
    }
}

/// `view` with levels in time taken, the attempt reviewed passing at Platinum as a new best and
/// the reference run's headline beside it, and a best reached at an earlier version.
fn with_levels(mut view: SandboxView) -> SandboxView {
    let session = view.session.as_mut().unwrap();
    let reached = |value, tier, mmr| ReachedView {
        value,
        level: LevelView { tier, mmr },
    };
    session.levels = Some(LevelsView {
        headline: HeadlineKind::TimeTaken,
        bars: Bars([1200, 1100, 1000, 900, 800]),
        set_by_author: true,
        run: Some(reached(900, LevelTier::Diamond, 1880)),
        best: Some(BestView {
            headline: HeadlineKind::TimeTaken,
            reached: reached(1050, LevelTier::Gold, 1520),
            earlier: true,
        }),
        value: Some(session.run_frame),
        compared: Some(380),
    });
    if let Some(ended) = session.attempt_ended.as_mut() {
        ended.outcome = AttemptOutcome::Passed;
        ended.level = Some(reached(950, LevelTier::Platinum, 1760));
        ended.new_best = true;
    }
    view
}

#[test]
fn levels_fit_the_opening_the_result_and_the_goals_at_both_sizes() {
    for (mode, id) in [
        (ScenarioMode::Opening, "sb_scenario_opening"),
        (ScenarioMode::Review, "sb_scenario_result"),
    ] {
        for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
            let view = with_levels(session_view(mode));
            let (_, rects) = drawn(&view, size, &[id, "sb_scenario_bar", "sb_scenario_goals"]);
            let card = rects[0].unwrap();
            assert!(
                card.bottom() < size.y * CONSOLE_TOP,
                "{mode:?} {size:?}: {card:?}"
            );
            assert!(card.top() > rects[1].unwrap().bottom(), "{mode:?} {size:?}");
            if let Some(goals) = rects[2] {
                assert!(goals.bottom() < size.y * CONSOLE_TOP, "{size:?}: {goals:?}");
            }
        }
    }
}

#[test]
fn the_goals_panel_keeps_off_the_timeline_and_the_result_off_the_goals_on_a_narrow_screen() {
    for size in [
        vec2(1024.0, 640.0),
        vec2(1280.0, 720.0),
        vec2(1920.0, 1080.0),
    ] {
        for mode in [ScenarioMode::Watch, ScenarioMode::Review] {
            let view = with_levels(session_view(mode));
            let (_, rects) = drawn(
                &view,
                size,
                &[
                    "sb_scenario_bar",
                    "sb_scenario_timeline",
                    "sb_scenario_goals",
                    "sb_scenario_result",
                ],
            );
            let goals = rects[2].unwrap();
            for above in [rects[0].unwrap(), rects[1].unwrap()] {
                assert!(
                    !goals.intersects(above),
                    "{mode:?} {size:?}: {goals:?} on {above:?}"
                );
            }
            assert!(goals.bottom() < size.y * CONSOLE_TOP, "{size:?}: {goals:?}");
            if let Some(card) = rects[3] {
                assert!(
                    !card.intersects(goals),
                    "{mode:?} {size:?}: {card:?} on {goals:?}"
                );
                assert!(card.left() >= 0.0, "{size:?}: {card:?}");
            }
        }
    }
}

/// `view` as a scenario taken from a moment of a replay, never saved: no goals, moments or
/// reference run, its attempt in Review stopped.
fn as_cut(mut view: SandboxView) -> SandboxView {
    let session = view.session.as_mut().unwrap();
    session.goals.clear();
    session.moments.clear();
    session.reference_goals = None;
    session.has_reference = true;
    session.cut = Some(CutView {
        you: crate::observer::RaceView::Terran,
        next: Some(crate::observer::RaceView::Zerg),
        from_replay: true,
        swapping: false,
        unsaved: true,
        saving: false,
        saved_as: None,
    });
    if let Some(ended) = session.attempt_ended.as_mut() {
        ended.outcome = AttemptOutcome::Stopped;
        ended.events.clear();
        ended.moments.clear();
    }
    view
}

#[test]
fn a_stopped_attempt_puts_its_result_up_only_where_the_scenario_was_taken_from_a_replay() {
    for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
        let view = as_cut(session_view(ScenarioMode::Review));
        let (out, rects) = drawn(&view, size, &["sb_scenario_result", "sb_scenario_bar"]);
        let card = rects[0].expect("the result is up");
        assert!(card.bottom() < size.y * CONSOLE_TOP, "{size:?}: {card:?}");
        assert!(
            card.top() > rects[1].unwrap().bottom(),
            "{size:?}: {card:?}"
        );
        assert!(out.hit_rects.contains(&card));

        let mut kept = view.clone();
        kept.session.as_mut().unwrap().cut = None;
        let (_, rects) = drawn(&kept, size, &["sb_scenario_result"]);
        assert_eq!(rects[0], None, "{size:?}");
    }
}

#[test]
fn saving_or_changing_the_opponent_from_the_result_leaves_it_up() {
    let size = vec2(1920.0, 1080.0);
    let view = as_cut(session_view(ScenarioMode::Review));
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, &view, size);
    let out = frame(&ctx, &mut ui, &view, size);
    let card = area(&ctx, "sb_scenario_result").expect("the result is up");
    assert!(out.hit_rects.contains(&card));
    for asked in [SessionCommand::Save, SessionCommand::SetOpponent(false)] {
        ui.issue(SandboxCommand::Session(asked));
        let out = frame(&ctx, &mut ui, &view, size);
        assert!(out.hit_rects.contains(&card), "{asked:?}");
    }
    ui.issue(SandboxCommand::Session(SessionCommand::Flip));
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(!out.hit_rects.contains(&card));
}

#[test]
fn the_goals_tool_shows_the_levels_and_fits_at_both_sizes() {
    for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
        for run in [None, Some((900, RunSourceView::Try))] {
            let ctx = context();
            let mut draft = made();
            draft.levels = Some(DraftLevelsView {
                headline: HeadlineKind::ValueKilled,
                bars: Bars([400, 500, 600, 700, 800]),
                run,
                nominal: 500,
                run_tier: LevelTier::Diamond,
            });
            let (mut ui, view) = editing_with_draft(Some(draft));
            ui.set_tool(Tool::Goals, None);
            frame(&ctx, &mut ui, &view, size);
            let out = frame(&ctx, &mut ui, &view, size);
            assert!(out.commands.is_empty(), "{:?}", out.commands);
            assert_inspector_fits(&ctx, size, "the levels");
        }
    }
}

#[test]
fn how_much_of_the_run_is_ready_counts_in_whole_percent() {
    let at = |frame, frames| {
        PreparingView {
            frame,
            frames,
            waiting: false,
        }
        .percent()
    };
    assert_eq!(at(0, 2880), 0);
    assert_eq!(at(1439, 2880), 49);
    assert_eq!(at(2880, 2880), 100);
    assert_eq!(at(3000, 2880), 100);
    assert_eq!(at(0, 0), 100);
}

#[test]
fn the_moment_watching_holds_on_stays_clear_of_the_bar_and_the_goals() {
    for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
        let (out, rects) = drawn(
            &session_view(ScenarioMode::Watch),
            size,
            &[
                "sb_scenario_moment_card",
                "sb_scenario_timeline",
                "sb_scenario_goals",
            ],
        );
        let card = rects[0].unwrap();
        assert!(
            card.top() >= rects[1].unwrap().bottom(),
            "{size:?}: {card:?}"
        );
        assert!(!card.intersects(rects[2].unwrap()), "{size:?}: {card:?}");
        assert!(card.bottom() < size.y * CONSOLE_TOP, "{size:?}: {card:?}");
        assert!(out.hit_rects.contains(&card));
    }
}

#[test]
fn the_strip_of_keys_stands_above_the_console() {
    for mode in [ScenarioMode::Watch, ScenarioMode::Try] {
        for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
            let (out, rects) = drawn(&session_view(mode), size, &["sb_scenario_keys"]);
            let strip = rects[0].unwrap();
            assert!(
                strip.bottom() < size.y * CONSOLE_TOP,
                "{mode:?} {size:?}: {strip:?}"
            );
            assert!(
                strip.left() > 0.0 && strip.right() < size.x,
                "{mode:?} {size:?}"
            );
            // It takes no clicks: the world under it is the game's.
            assert!(!out.hit_rects.contains(&strip), "{mode:?}");
        }
    }
}

/// The commands the keys `keys` ask for, pressed one after another in `mode`.
fn keyed(view: &SandboxView, keys: &[(egui::Key, egui::Modifiers)]) -> (Vec<bool>, SandboxFrame) {
    let ctx = context();
    let mut ui = SandboxUi::default();
    let size = vec2(1920.0, 1080.0);
    frame(&ctx, &mut ui, view, size);
    let taken = keys
        .iter()
        .map(|&(key, modifiers)| ui.scenario_key(key, modifiers))
        .collect();
    (taken, frame(&ctx, &mut ui, view, size))
}

fn session(command: SessionCommand) -> SandboxCommand {
    SandboxCommand::Session(command)
}

#[test]
fn each_mode_answers_to_its_own_keys() {
    use egui::{Key, Modifiers};
    let none = Modifiers::NONE;
    let (taken, out) = keyed(
        &session_view(ScenarioMode::Opening),
        &[(Key::F6, none), (Key::Space, none), (Key::F7, none)],
    );
    assert_eq!(taken, [true, false, false]);
    assert_eq!(out.commands, [session(SessionCommand::Watch)]);

    let (taken, out) = keyed(
        &session_view(ScenarioMode::Watch),
        &[(Key::Space, none), (Key::Tab, none), (Key::F5, none)],
    );
    assert_eq!(taken, [true, false, true]);
    assert_eq!(
        out.commands,
        [
            session(SessionCommand::Continue),
            session(SessionCommand::Try)
        ]
    );

    let (taken, out) = keyed(
        &session_view(ScenarioMode::Try),
        &[
            (Key::Space, none),
            (Key::F6, none),
            (Key::Minus, none),
            (Key::F7, none),
            (Key::F5, none),
        ],
    );
    assert_eq!(taken, [false, false, false, true, true]);
    assert_eq!(
        out.commands,
        [
            session(SessionCommand::Rewind),
            session(SessionCommand::Try)
        ]
    );
}

#[test]
fn space_puts_the_result_away_to_review_the_attempt_from_its_start() {
    use egui::{Key, Modifiers};
    let none = Modifiers::NONE;
    let view = session_view(ScenarioMode::Review);
    let ctx = context();
    let mut ui = SandboxUi::default();
    let size = vec2(1920.0, 1080.0);
    frame(&ctx, &mut ui, &view, size);
    // The result is up: Tab and Shift+F5 wait until it is put away.
    assert!(!ui.scenario_key(Key::Tab, none));
    assert!(ui.scenario_key(Key::Space, none));
    let out = frame(&ctx, &mut ui, &view, size);
    assert_eq!(
        out.commands,
        [
            session(SessionCommand::Seek(0)),
            SandboxCommand::SetPaused(false)
        ]
    );
    assert!(
        ctx.memory(|memory| memory.area_rect(Id::new("sb_scenario_result")))
            .is_some(),
        "drawn on the frame before"
    );
    frame(&ctx, &mut ui, &view, size);
    // On the frame the attempt failed, it can't be tried on from.
    assert!(ui.scenario_key(Key::Tab, none));
    assert!(ui.scenario_key(Key::F5, Modifiers::SHIFT));
    let out = frame(&ctx, &mut ui, &view, size);
    assert_eq!(out.commands, [session(SessionCommand::Flip)]);
    // Played back to before it failed, it can.
    let mut earlier = view.clone();
    earlier.session.as_mut().unwrap().run_frame = 200;
    frame(&ctx, &mut ui, &earlier, size);
    assert!(ui.scenario_key(Key::F5, Modifiers::SHIFT));
    let out = frame(&ctx, &mut ui, &earlier, size);
    assert_eq!(out.commands, [session(SessionCommand::TryFromHere)]);
}

#[test]
fn holding_the_rewind_key_rewinds_again_every_few_repeats() {
    use egui::{Key, Modifiers};
    let view = session_view(ScenarioMode::Try);
    let ctx = context();
    let mut ui = SandboxUi::default();
    let size = vec2(1920.0, 1080.0);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.scenario_key(Key::F7, Modifiers::NONE));
    for _ in 0..12 {
        ui.scenario_key_repeated(Key::F7);
    }
    let out = frame(&ctx, &mut ui, &view, size);
    assert_eq!(out.commands, vec![session(SessionCommand::Rewind); 3]);
}

#[test]
fn only_watching_and_reviewing_pause() {
    for mode in MODES {
        let view = session_view(mode);
        let ctx = context();
        let mut ui = SandboxUi::default();
        let size = vec2(1920.0, 1080.0);
        frame(&ctx, &mut ui, &view, size);
        ui.toggle_paused();
        let out = frame(&ctx, &mut ui, &view, size);
        let pauses = matches!(mode, ScenarioMode::Watch | ScenarioMode::Review);
        assert_eq!(!out.commands.is_empty(), pauses, "{mode:?}");
    }
}

/// A scenario being made: a goal of each kind.
fn draft() -> ScenarioDraftView {
    let goal = |kind, pass, owner, label: Option<&str>, amount| DraftGoalView {
        kind,
        pass,
        owner,
        label: label.map(String::from),
        amount,
        available: None,
        area: None,
    };
    ScenarioDraftView {
        goals: vec![
            goal(GoalKind::Kill, true, Some(1), Some("Zergling"), 12),
            goal(GoalKind::LoseMoreThan, false, None, None, 2),
            goal(GoalKind::Survive, true, None, None, 90),
        ],
        ..ScenarioDraftView::default()
    }
}

fn editing_with_draft(draft: Option<ScenarioDraftView>) -> (SandboxUi, SandboxView) {
    let (ui, mut view) = busiest();
    view.mode = Mode::Edit;
    view.scenario_draft = draft;
    (ui, view)
}

#[test]
fn the_edit_bar_with_its_three_modes_fits_its_band() {
    for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
        let ctx = context();
        let (mut ui, view) = editing_with_draft(Some(draft()));
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        let bar = ctx
            .memory(|memory| memory.area_rect(Id::new("sb_sandbox_bar")))
            .unwrap();
        let band_end = size.x - RESOURCES_WIDTH * size.y / 1080.0;
        assert!(
            bar.right() < band_end,
            "{size:?}: {bar:?} runs past {band_end}"
        );
    }
}

#[test]
fn a_game_that_is_no_scenario_yet_shows_its_parts_once_an_author_tool_is_picked() {
    let size = vec2(1920.0, 1080.0);
    let ctx = context();
    let (mut ui, mut view) = editing_with_draft(Some(ScenarioDraftView::default()));
    view.scenario = ScenarioView::default();
    view.selection = None;
    let goals_row = Id::new(("sb_scenario_summary", "goals"));
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    assert!(
        ctx.read_response(goals_row).is_none(),
        "slim until authored"
    );
    assert!(
        ctx.read_response(Id::new(("sb_sandbox_cheat", Cheat::FastBuild as u8)))
            .is_some()
    );
    ui.set_tool(Tool::Areas, None);
    ui.set_tool(Tool::Select, None);
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    assert!(
        ctx.read_response(goals_row).is_some(),
        "shown once an author tool was picked"
    );

    // A game started from a saved scenario shows them from the start.
    let ctx = context();
    let (mut ui, view) = editing_with_draft(Some(ScenarioDraftView::default()));
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    assert!(ctx.read_response(goals_row).is_some());
}

#[test]
fn try_is_there_only_once_the_scenario_has_something_to_pass() {
    let size = vec2(1920.0, 1080.0);
    let segment = Id::new(("sb_sandbox_mode", 2usize));
    let shown = |view: &SandboxView| {
        let ctx = context();
        let mut ui = SandboxUi::default();
        frame(&ctx, &mut ui, view, size);
        frame(&ctx, &mut ui, view, size);
        ctx.read_response(segment).is_some()
    };
    let mut losses_only = draft();
    losses_only.goals.retain(|x| !x.pass);
    for draft in [None, Some(ScenarioDraftView::default()), Some(losses_only)] {
        let (_, mut view) = editing_with_draft(draft);
        assert!(!shown(&view));
        view.mode = Mode::Play;
        assert!(!shown(&view));
    }

    let (mut ui, mut view) = editing_with_draft(Some(draft()));
    assert!(shown(&view));
    let commands = click(&view, &mut ui, size, |ctx| widget(ctx, segment));
    assert_eq!(commands, [SandboxCommand::SetMode(Mode::Scenario)]);

    // There is no way back to Edit from an attempt here.
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    let mut ui = SandboxUi::default();
    let commands = click(&view, &mut ui, size, |ctx| widget(ctx, segment));
    assert_eq!(commands, []);
}

/// A scenario being tried, from the builder (`from_builder`) or in a game started to play it.
fn playing(from_builder: bool) -> (SandboxUi, SandboxView) {
    let (ui, mut view) = editing_with_draft(Some(draft()));
    view.mode = match from_builder {
        true => Mode::Scenario,
        false => Mode::Play,
    };
    view.session = Some(SessionView {
        mode: ScenarioMode::Try,
        from_builder,
        shown: Some(RunShown::Attempt),
        attempts: 1,
        ..SessionView::default()
    });
    (ui, view)
}

#[test]
fn esc_goes_back_to_edit_only_from_a_scenario_played_in_the_builder() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = playing(true);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.escape());
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(out.commands.contains(&SandboxCommand::SetMode(Mode::Edit)));

    let (mut ui, view) = playing(false);
    frame(&ctx, &mut ui, &view, size);
    assert!(!ui.escape());
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(out.commands.is_empty(), "{:?}", out.commands);
}

#[test]
fn esc_puts_the_result_away_before_it_goes_back_to_edit() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let mut view = session_view(ScenarioMode::Review);
    view.mode = Mode::Scenario;
    view.session.as_mut().unwrap().from_builder = true;
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.escape());
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(out.commands.is_empty(), "{:?}", out.commands);
    assert!(ui.escape());
    let out = frame(&ctx, &mut ui, &view, size);
    assert_eq!(out.commands, [SandboxCommand::SetMode(Mode::Edit)]);
}

#[test]
fn the_goals_tool_lets_go_of_a_goal_being_set_up_before_it_lets_go_of_itself() {
    let (mut ui, _) = editing_with_draft(Some(draft()));
    ui.set_tool(Tool::Goals, None);
    ui.authoring.goal_form = Some(authoring::GoalForm {
        kind: authoring::NewKind::TimeRunsOut,
        owner: None,
        unit_type: None,
        amount: 60,
        area: None,
        gas: false,
    });
    assert!(ui.escape(), "Esc lets go of the goal being set up");
    assert!(ui.authoring.goal_form.is_none());
    assert_eq!(ui.tool, Tool::Goals);
    assert!(ui.escape());
    assert_eq!(ui.tool, Tool::Select);
}

#[test]
fn the_goals_tool_fits_its_inspector_at_both_sizes() {
    for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
        for tool in [Tool::Goals, Tool::Select, Tool::Areas, Tool::Reference] {
            let ctx = context();
            let (mut ui, view) = editing_with_draft(Some(made()));
            ui.set_tool(tool, None);
            frame(&ctx, &mut ui, &view, size);
            frame(&ctx, &mut ui, &view, size);
            let inspector = ctx
                .memory(|memory| memory.area_rect(Id::new("sb_sandbox_inspector")))
                .unwrap();
            let (origin, _) = inspector::place(Rect::from_min_size(pos2(0.0, 0.0), size));
            assert_eq!(inspector.min, origin, "{size:?} {tool:?}");
            assert!(
                inspector.right() <= size.x,
                "{size:?} {tool:?}: {inspector:?}"
            );
            let command_card_top = size.y * 733.0 / 1080.0;
            assert!(
                inspector.bottom() <= command_card_top,
                "{size:?} {tool:?}: {inspector:?} runs onto the command card"
            );
        }
    }
}

#[test]
fn every_kind_of_goal_is_worded() {
    for kind in [
        GoalKind::Kill,
        GoalKind::Have,
        GoalKind::Reach,
        GoalKind::Spot,
        GoalKind::Gather,
        GoalKind::Survive,
        GoalKind::LoseMoreThan,
        GoalKind::EnemyEnters,
        GoalKind::TimeRunsOut,
    ] {
        let rule = scenario_play::goal_rule(kind, None, 90);
        assert!(!rule.is_empty() && !rule.contains("{{"), "{kind:?}: {rule}");
    }
    assert_eq!(
        scenario_play::goal_rule(GoalKind::TimeRunsOut, None, 90),
        "Time limit: 1:30"
    );
    assert_eq!(
        scenario_play::goal_rule(GoalKind::LoseMoreThan, Some("Marines"), 0),
        "Marines lost: none"
    );
}

/// A scenario being made, with its areas, a reference run and moments along it.
fn made() -> ScenarioDraftView {
    let mut draft = draft();
    draft.areas = vec![AreaView {
        name: "Natural ramp".into(),
        rect: Rect::from_min_size(pos2(600.0, 300.0), vec2(160.0, 120.0)),
    }];
    draft.goals.push(DraftGoalView {
        kind: GoalKind::EnemyEnters,
        pass: false,
        owner: None,
        label: Some("Natural ramp".into()),
        amount: 1,
        available: None,
        area: Some(0),
    });
    draft.reference_frames = Some(1200);
    draft.can_record = true;
    draft.sides = vec![DraftSideView {
        player: 1,
        controlled_by: SideControl::Recorded,
        recording_frames: Some(1080),
        then: SideEnd::AttackMoveTo(0),
        groups: Vec::new(),
    }];
    draft.moments = vec![
        DraftMomentView {
            frame: 240,
            window: 48,
            caption: Some("Pull the Mutalisks back over the cliff".into()),
            marks: vec![
                MarkView::Move {
                    from: Some(pos2(500.0, 500.0)),
                    to: pos2(800.0, 420.0),
                    radius: 20.0,
                },
                MarkView::Key { text: "H".into() },
            ],
        },
        DraftMomentView {
            frame: 720,
            window: 48,
            caption: None,
            marks: Vec::new(),
        },
    ];
    draft
}

/// The builder looking over the reference run of [`made`], at `run_frame`.
fn previewing(run_frame: u32) -> (SandboxUi, SandboxView) {
    let (mut ui, mut view) = editing_with_draft(Some(made()));
    ui.set_tool(Tool::Reference, None);
    view.mode = Mode::Scenario;
    view.paused = true;
    view.session = Some(SessionView {
        mode: ScenarioMode::Watch,
        from_builder: true,
        preview: true,
        has_reference: true,
        shown: Some(RunShown::Reference),
        run_frame,
        run_frames: Some(1200),
        ..SessionView::default()
    });
    (ui, view)
}

fn area(ctx: &Context, id: &str) -> Option<Rect> {
    ctx.memory(|memory| memory.area_rect(Id::new(id)))
}

#[test]
fn a_tool_is_picked_with_alt_and_its_digit() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = editing_with_draft(Some(made()));
    frame(&ctx, &mut ui, &view, size);
    let alt = egui::Modifiers::ALT;
    for (key, tool) in [
        (egui::Key::Num4, Tool::Areas),
        (egui::Key::Num6, Tool::Reference),
        (egui::Key::Num5, Tool::Goals),
        (egui::Key::Num1, Tool::Select),
    ] {
        assert!(ui.scenario_key(key, alt), "{key:?}");
        assert_eq!(ui.tool, tool);
    }
    assert!(
        !ui.scenario_key(egui::Key::Num4, egui::Modifiers::NONE),
        "a digit alone is the game's"
    );
}

#[test]
fn the_reference_tool_opens_the_run_to_look_over_once() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = editing_with_draft(Some(made()));
    ui.set_tool(Tool::Reference, None);
    let preview = SandboxCommand::Session(SessionCommand::Preview);
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(out.commands.contains(&preview), "{:?}", out.commands);
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(!out.commands.contains(&preview), "{:?}", out.commands);
}

#[test]
fn the_run_looked_over_keeps_the_builder_up_until_the_tool_is_put_away() {
    let ctx = context();
    for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
        let (mut ui, view) = previewing(300);
        frame(&ctx, &mut ui, &view, size);
        let out = frame(&ctx, &mut ui, &view, size);
        assert!(out.commands.is_empty(), "{:?}", out.commands);
        let bar = area(&ctx, "sb_sandbox_bar").expect("the builder's bar");
        let strip = area(&ctx, "sb_sandbox_reference_strip").expect("the strip");
        let inspector = area(&ctx, "sb_sandbox_inspector").expect("the inspector");
        assert!(
            strip.top() >= bar.bottom(),
            "{size:?}: {strip:?} under {bar:?}"
        );
        assert!(
            strip.right() <= inspector.left(),
            "{size:?}: {strip:?} beside {inspector:?}"
        );
        ui.set_tool(Tool::Select, None);
        let out = frame(&ctx, &mut ui, &view, size);
        assert!(
            out.commands
                .contains(&SandboxCommand::Session(SessionCommand::Leave)),
            "{:?}",
            out.commands
        );
    }
}

#[test]
fn a_moment_is_added_where_the_run_is() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = previewing(300);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.scenario_key(egui::Key::M, egui::Modifiers::NONE));
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(
        out.commands
            .contains(&SandboxCommand::EditScenario(ScenarioEdit::AddMoment {
                frame: 300
            })),
        "{:?}",
        out.commands
    );
}

#[test]
fn recording_again_asks_first_and_esc_keeps_the_run() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = previewing(300);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.scenario_key(egui::Key::R, egui::Modifiers::ALT));
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(
        !out.commands.contains(&SandboxCommand::Record),
        "{:?}",
        out.commands
    );
    assert!(ui.escape(), "Esc keeps the run");
    assert_eq!(ui.tool, Tool::Reference);

    let (mut ui, mut view) = editing_with_draft(Some(ScenarioDraftView {
        can_record: true,
        ..made()
    }));
    view.scenario_draft.as_mut().unwrap().reference_frames = None;
    ui.set_tool(Tool::Reference, None);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.scenario_key(egui::Key::R, egui::Modifiers::ALT));
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(
        out.commands.contains(&SandboxCommand::Record),
        "{:?}",
        out.commands
    );
}

#[test]
fn esc_lets_go_of_the_moment_picked_before_the_tool() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = previewing(240);
    ui.reference.pick_for_test(0);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.escape());
    assert_eq!(ui.tool, Tool::Reference);
    assert!(ui.escape(), "Esc puts the tool away");
    assert_eq!(ui.tool, Tool::Select);
}

#[test]
fn saving_while_the_run_is_looked_over_leaves_it_first() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = previewing(300);
    frame(&ctx, &mut ui, &view, size);
    ui.issue(SandboxCommand::SaveScenario { as_new: false });
    let out = frame(&ctx, &mut ui, &view, size);
    assert_eq!(
        out.commands,
        [
            SandboxCommand::Session(SessionCommand::Leave),
            SandboxCommand::SaveScenario { as_new: false },
        ]
    );
}

#[test]
fn a_side_with_none_of_its_own_holds_still() {
    let draft = made();
    assert_eq!(draft.side(1).controlled_by, SideControl::Recorded);
    let other = draft.side(3);
    assert_eq!(other.controlled_by, SideControl::HoldStill);
    assert_eq!(other.recording_frames, None);
}

#[test]
fn the_reference_run_warns_of_the_opponents_after_the_position() {
    let mut draft = made();
    assert_eq!(draft.stale_reference(), None);
    draft.reference_stale.goals = true;
    draft.reference_stale.opponents = true;
    let opponents = draft.stale_reference().unwrap();
    assert!(opponents.contains("recorded sides"), "{opponents}");
    draft.reference_stale.position = true;
    let position = draft.stale_reference().unwrap();
    assert!(position.contains("position"), "{position}");
}

#[test]
fn the_take_being_recorded_names_who_it_records() {
    let (_, mut view) = editing_with_draft(Some(made()));
    let draft = view.scenario_draft.as_mut().unwrap();
    draft.recording = true;
    let line = reference::recorded_line(&view, view.scenario_draft.as_ref().unwrap());
    assert_eq!(line, "Recording · You");
    assert!(reference::recording_cursor_hint(&view).is_some());
    view.scenario_draft.as_mut().unwrap().recording_sides = vec![RecordingSideView {
        player: 1,
        replacing: true,
    }];
    let line = reference::recorded_line(&view, view.scenario_draft.as_ref().unwrap());
    assert_eq!(line, "Recording · You, Zerg (replacing)");
}

#[test]
fn a_recorded_side_fits_the_inspector_at_1024_by_640() {
    let size = vec2(1024.0, 640.0);
    for then in [SideEnd::Stay, SideEnd::AttackMoveTo(0), SideEnd::Hunt] {
        let ctx = context();
        let mut draft = made();
        draft.sides[0].then = then;
        let (mut ui, view) = editing_with_draft(Some(draft));
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        let inspector = ctx
            .memory(|memory| memory.area_rect(Id::new("sb_sandbox_inspector")))
            .unwrap();
        assert!(inspector.right() <= size.x, "{then:?}: {inspector:?}");
        assert!(inspector.bottom() <= size.y, "{then:?}: {inspector:?}");
    }
}

/// A scenario being made whose computer side follows simple rules: a group with orders and every
/// reaction, named long enough to be cut, and a quieter one.
fn ruled() -> ScenarioDraftView {
    let order = |frame, kind, target| DraftOrderView {
        frame,
        kind,
        target,
    };
    let mut draft = made();
    draft.sides = vec![DraftSideView {
        player: 1,
        controlled_by: SideControl::Rules,
        recording_frames: None,
        then: SideEnd::Stay,
        groups: vec![
            DraftGroupView {
                name: "Zerglings holding the natural ramp".into(),
                units: 12,
                centre: Some(pos2(900.0, 420.0)),
                orders: vec![
                    order(0, GroupOrderKind::Move, Some(pos2(700.0, 380.0))),
                    order(240, GroupOrderKind::AttackMove, Some(pos2(600.0, 300.0))),
                    order(480, GroupOrderKind::Hold, None),
                ],
                fight_back: true,
                retreat: Some((30, pos2(1100.0, 500.0))),
                chase: Some(7),
                repeat_every: Some(720),
            },
            DraftGroupView {
                name: "Hydralisks".into(),
                units: 4,
                centre: Some(pos2(1000.0, 460.0)),
                orders: vec![order(360, GroupOrderKind::Patrol, Some(pos2(800.0, 300.0)))],
                ..DraftGroupView::default()
            },
        ],
    }];
    draft
}

/// [`ruled`] with its first group open, the cursor at 300 frames and its attack-move selected.
fn group_open() -> ScenarioDraftView {
    ScenarioDraftView {
        editing: GroupEditingView {
            group: Some((1, 0)),
            cursor: 300,
            order: Some(1),
            selected_in_group: 0,
        },
        ..ruled()
    }
}

/// Draws `view` twice, then presses and lets go of the primary button at the screen point where
/// `target` says, over two more frames. Returns the commands those two frames sent.
fn click(
    view: &SandboxView,
    ui: &mut SandboxUi,
    size: Vec2,
    target: impl FnOnce(&Context) -> egui::Pos2,
) -> Vec<SandboxCommand> {
    let ctx = context();
    frame(&ctx, ui, view, size);
    frame(&ctx, ui, view, size);
    let at = target(&ctx);
    let pass = |events: Vec<Event>, ui: &mut SandboxUi| {
        ctx.begin_pass(RawInput {
            screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), size)),
            events,
            ..Default::default()
        });
        let out = ui.frame(&ctx, view, None);
        let mut drawn = ctx.end_pass();
        let _ = ctx.tessellate(drawn.shapes, ctx.pixels_per_point());
        drawn.textures_delta.clear();
        out.commands
    };
    let button = |pressed| Event::PointerButton {
        pos: at,
        button: PointerButton::Primary,
        pressed,
        modifiers: Modifiers::NONE,
    };
    let mut commands = pass(vec![Event::PointerMoved(at), button(true)], ui);
    commands.extend(pass(vec![button(false)], ui));
    commands
}

/// The middle of the widget `id` as the last frame drew it.
fn widget(ctx: &Context, id: Id) -> egui::Pos2 {
    ctx.read_response(id)
        .unwrap_or_else(|| panic!("{id:?} was drawn"))
        .rect
        .center()
}

fn scenario_edit(edit: ScenarioEdit) -> SandboxCommand {
    SandboxCommand::EditScenario(edit)
}

/// Asserts the inspector stands within a screen of `size`, above the command card.
fn assert_inspector_fits(ctx: &Context, size: Vec2, what: &str) {
    let inspector = area(ctx, "sb_sandbox_inspector").expect("the inspector");
    assert!(
        inspector.right() <= size.x,
        "{what} {size:?}: {inspector:?}"
    );
    assert!(
        inspector.bottom() <= size.y * 733.0 / 1080.0,
        "{what} {size:?}: {inspector:?} runs onto the command card"
    );
}

#[test]
fn a_side_following_simple_rules_lists_its_groups_and_opens_one_when_clicked() {
    for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
        let ctx = context();
        let (mut ui, view) = editing_with_draft(Some(ruled()));
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        assert_inspector_fits(&ctx, size, "the scenario with a side's groups");
        assert!(
            area(&ctx, "sb_sandbox_orders_strip").is_none(),
            "no strip with no group open"
        );
    }
    let (mut ui, view) = editing_with_draft(Some(ruled()));
    let commands = click(&view, &mut ui, vec2(1920.0, 1440.0), |ctx| {
        widget(ctx, Id::new(("sb_rules_group", (1u8, 1usize))))
    });
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::OpenGroup(Some((1, 1))))]
    );
}

#[test]
fn a_side_following_simple_rules_with_no_groups_says_how_to_make_one() {
    let mut draft = ruled();
    draft.sides[0].groups.clear();
    let ctx = context();
    let size = vec2(1024.0, 640.0);
    let (mut ui, view) = editing_with_draft(Some(draft));
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    assert_inspector_fits(&ctx, size, "a side with no groups");
}

#[test]
fn a_computer_sides_selection_offers_a_group_of_it() {
    for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
        let ctx = context();
        let (mut ui, mut view) = editing_with_draft(Some(ruled()));
        view.selection = Some(SelectionView {
            count: 6,
            name: Some("Zergling".into()),
            icon: None,
            owner: 1,
            unit_type: Some(37),
            hit_points: 210,
            max_hit_points: 210,
            order: Some(OrderView::Idle),
        });
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        assert_inspector_fits(&ctx, size, "a computer's selection");
    }
}

#[test]
fn an_open_group_shows_its_detail_and_the_orders_strip_at_both_sizes() {
    for size in [
        vec2(1024.0, 640.0),
        vec2(1280.0, 720.0),
        vec2(1920.0, 1080.0),
    ] {
        for picking in [false, true] {
            let ctx = context();
            let (mut ui, view) = editing_with_draft(Some(group_open()));
            if picking {
                ui.groups.pick_retreat_for_test();
            }
            frame(&ctx, &mut ui, &view, size);
            let out = frame(&ctx, &mut ui, &view, size);
            assert!(out.commands.is_empty(), "{:?}", out.commands);
            assert_inspector_fits(&ctx, size, "an open group");
            let bar = area(&ctx, "sb_sandbox_bar").expect("the bar");
            let strip = area(&ctx, "sb_sandbox_orders_strip").expect("the orders strip");
            let inspector = area(&ctx, "sb_sandbox_inspector").unwrap();
            assert!(strip.top() >= bar.bottom(), "{size:?}: {strip:?}");
            assert!(
                strip.right() <= inspector.left(),
                "{size:?}: {strip:?} beside {inspector:?}"
            );
            assert!(out.hit_rects.contains(&strip), "{size:?}");
            assert!(
                area(&ctx, "sb_sandbox_reference_strip").is_none(),
                "{size:?}"
            );
        }
    }
}

#[test]
fn the_reference_tool_takes_the_strip_from_the_open_group() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    ui.set_tool(Tool::Reference, None);
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    assert!(area(&ctx, "sb_sandbox_reference_strip").is_some());
    assert!(area(&ctx, "sb_sandbox_orders_strip").is_none());
}

#[test]
fn an_open_groups_reaction_and_order_chips_ask_for_their_changes() {
    let size = vec2(1920.0, 1440.0);
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    let commands = click(&view, &mut ui, size, |ctx| {
        widget(ctx, Id::new(("sb_rules_fight_back", (1u8, 0usize))))
    });
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::SetFightBack {
            group: (1, 0),
            on: false,
        })]
    );
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    let commands = click(&view, &mut ui, size, |ctx| {
        widget(ctx, Id::new(("sb_rules_order", (1u8, 0usize), 2usize)))
    });
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::SelectOrder(Some(2)))]
    );
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    let commands = click(&view, &mut ui, size, |ctx| {
        widget(
            ctx,
            Id::new(("sb_rules_order_kind", (1u8, 0usize), 1usize, 2usize)),
        )
    });
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::SetOrderKind {
            group: (1, 0),
            order: 1,
            kind: OrderChoice::Patrol,
        })]
    );
}

#[test]
fn the_orders_track_sets_the_cursor_and_selects_an_order_by_its_diamond() {
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    let commands = click(&view, &mut ui, size, |ctx| {
        let track = ctx
            .read_response(Id::new("sb_rules_orders_track"))
            .unwrap()
            .rect;
        pos2(track.right() - 2.0, track.center().y)
    });
    // The timeline runs a minute, the longest of what it spans: its end is near frame 1440.
    let [SandboxCommand::EditScenario(ScenarioEdit::SetOrderCursor(frame))] = commands[..] else {
        panic!("{commands:?}");
    };
    assert!((1430..=1440).contains(&frame), "{frame}");
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    let commands = click(&view, &mut ui, size, |ctx| {
        let track = ctx
            .read_response(Id::new("sb_rules_orders_track"))
            .unwrap()
            .rect;
        // The open group's order at 480 frames, of the 1440 the track spans.
        pos2(track.left() + track.width() / 3.0, track.center().y)
    });
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::SelectOrder(Some(2)))]
    );
}

#[test]
fn picking_the_retreat_point_takes_the_next_click_on_the_map() {
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    ui.groups.pick_retreat_for_test();
    let commands = click(&view, &mut ui, size, |_| pos2(700.0, 400.0));
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::SetRetreat {
            group: (1, 0),
            below: Some(30),
            at: Some(pos2(700.0, 400.0)),
        })]
    );
}

#[test]
fn esc_lets_go_of_the_retreat_pick_then_the_tool_then_the_group() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = editing_with_draft(Some(group_open()));
    frame(&ctx, &mut ui, &view, size);
    ui.groups.pick_retreat_for_test();
    ui.tool = Tool::Areas;
    assert!(ui.escape(), "the retreat being picked");
    assert_eq!(ui.tool, Tool::Areas);
    assert!(ui.escape(), "the tool");
    assert_eq!(ui.tool, Tool::Select);
    assert!(ui.escape(), "the group");
    let out = frame(&ctx, &mut ui, &view, size);
    assert_eq!(out.commands, [scenario_edit(ScenarioEdit::OpenGroup(None))]);
}

/// Runs one pass of a field of `max` units holding `typed`, with `events` as its input.
fn type_into_field(ctx: &Context, typed: &mut String, max: usize, events: Vec<Event>) {
    let id = Id::new("typed field");
    ctx.memory_mut(|x| x.request_focus(id));
    ctx.begin_pass(RawInput {
        screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(1280.0, 720.0))),
        events,
        ..Default::default()
    });
    egui::Area::new(Id::new("field area")).show(ctx, |ui| {
        ui.set_width(300.0);
        inspector::text_field(ui, id, typed, "", max);
    });
    let mut pass = ctx.end_pass();
    let _ = ctx.tessellate(pass.shapes, ctx.pixels_per_point());
    pass.textures_delta.clear();
}

#[test]
fn a_field_takes_any_text_up_to_its_limit_in_utf16_units() {
    let ctx = context();
    let mut typed = String::new();
    type_into_field(&ctx, &mut typed, 8, Vec::new());
    type_into_field(&ctx, &mut typed, 8, vec![Event::Text("Мута 🙂".into())]);
    assert_eq!(typed, "Мута 🙂");
    // A second emoji would make 9 units.
    type_into_field(&ctx, &mut typed, 8, vec![Event::Text("🙂".into())]);
    assert_eq!(typed, "Мута 🙂");
}

#[test]
fn a_field_shows_what_an_input_method_composes_and_keeps_what_it_commits() {
    let ctx = context();
    let mut typed = String::from("微操 ");
    type_into_field(&ctx, &mut typed, 32, Vec::new());
    let preedit = |text: &str| {
        Event::Ime(egui::ImeEvent::Preedit {
            text: text.into(),
            active_range_chars: None,
        })
    };
    type_into_field(&ctx, &mut typed, 32, vec![preedit("ㅁ")]);
    assert_eq!(typed, "微操 ㅁ");
    type_into_field(&ctx, &mut typed, 32, vec![preedit("뮤")]);
    assert_eq!(typed, "微操 뮤");
    type_into_field(
        &ctx,
        &mut typed,
        32,
        vec![
            Event::Ime(egui::ImeEvent::Commit("뮤".into())),
            preedit("ㅌ"),
        ],
    );
    assert_eq!(typed, "微操 뮤ㅌ");
    type_into_field(&ctx, &mut typed, 32, vec![preedit("탈")]);
    type_into_field(
        &ctx,
        &mut typed,
        32,
        vec![Event::Ime(egui::ImeEvent::Commit("탈".into())), preedit("")],
    );
    assert_eq!(typed, "微操 뮤탈");
}

/// Emoji are left out: egui's own emoji face, an older set, ends every chain, and it is also the
/// face of the glyph drawn for a missing one, which `has_glyph` can't tell apart.
#[test]
fn a_fields_font_draws_cyrillic_hangul_and_hanzi() {
    let ctx = Context::default();
    let fonts = crate::load_dynamic_fonts(
        &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../files/fonts/dynamic"),
    );
    assert!(!fonts.is_empty(), "the dynamic fonts are in the checkout");
    crate::install_fonts_and_style(&ctx, &fonts);
    ctx.begin_pass(RawInput::default());
    let font = text::body(13.5, text::BodyWeight::Regular).font;
    for c in "Мута 뮤탈 微操".chars().filter(|x| !x.is_whitespace()) {
        assert!(
            ctx.fonts_mut(|x| x.has_glyph(&font, c)),
            "no glyph for {c:?}"
        );
    }
    ctx.end_pass().textures_delta.clear();
}
