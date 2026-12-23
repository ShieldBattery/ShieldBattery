use egui::{
    Color32, Context, Event, Id, LayerId, Modifiers, MouseWheelUnit, Order, PointerButton,
    RawInput, Rect, Vec2, pos2, vec2,
};

use super::bar::{BAND_START, MoreRow, RESOURCES_WIDTH, more_row_id};
use super::icons::Icon;
use super::palette::{WHEEL_NOTCH, roster, shared_first_word};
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
        research: ResearchState::default(),
    }
}

/// The most the bar holds: the game paused after 0:00, with something changed there.
fn busiest() -> (SandboxUi, SandboxView) {
    let view = SandboxView {
        mode: Mode::Run,
        clock: 85_690,
        edited: true,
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
        ..SandboxView::default()
    };
    (SandboxUi::default(), view)
}

/// A game on its setup.
fn on_setup() -> (SandboxUi, SandboxView) {
    let (ui, mut view) = busiest();
    view.mode = Mode::Setup;
    view.clock = 0;
    view.edited = false;
    (ui, view)
}

/// A game started to try its map out, running.
fn demo() -> (SandboxUi, SandboxView) {
    let (ui, mut view) = busiest();
    view.demo = true;
    view.paused = false;
    view.edited = false;
    (ui, view)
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
        let (bar, band_end) = bar_and_band(size);
        let (_, view) = busiest();
        assert!(bar.left() >= BAND_START * size.y / 1080.0, "{bar:?}");
        assert!(bar.right() < band_end, "{bar:?} runs past {band_end}");
        for icon in [Icon::Restart, Icon::Units, Icon::Cheats, Icon::Scenario] {
            assert!(
                chip_width(&view, size, icon).unwrap() > 60.0,
                "{icon:?} is named"
            );
        }
    }
}

/// How wide the bar's chip of `icon` is on a screen of `size`, if it has it.
fn chip_width(view: &SandboxView, size: Vec2, icon: Icon) -> Option<f32> {
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, view, size);
    frame(&ctx, &mut ui, view, size);
    ctx.read_response(Id::new(("sb_sandbox_chip", icon)))
        .map(|x| x.rect.width())
}

#[test]
fn the_bar_keeps_off_the_network_chip_and_the_resources_at_every_size() {
    for pixels in [
        vec2(1024.0, 640.0),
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
fn a_demos_bar_names_its_controls_at_every_window_size_but_restart_on_the_narrowest() {
    let (_, view) = demo();
    let named = |size, icon| chip_width(&view, size, icon).unwrap() > 60.0;
    for size in [
        vec2(1024.0, 640.0),
        vec2(1280.0, 720.0),
        vec2(1600.0, 1200.0),
        vec2(1920.0, 1080.0),
    ] {
        assert!(named(size, Icon::Units), "{size:?}");
        assert!(named(size, Icon::Cheats), "{size:?}");
        assert_eq!(named(size, Icon::Restart), size.x > 1024.0, "{size:?}");
    }
}

#[test]
fn a_four_by_three_screen_gets_a_played_scenarios_bar_in_glyphs() {
    let screen = Rect::from_min_size(pos2(0.0, 0.0), vec2(1600.0, 1200.0));
    assert!(BarLayout::for_screen(screen).compact);
}

#[test]
fn the_units_placed_last_are_listed_only_where_they_fit() {
    let height = |size: Vec2, recent: &[u16]| {
        let ctx = context();
        let (mut ui, view) = on_setup();
        ui.palette.recent = recent.to_vec();
        for _ in 0..3 {
            frame(&ctx, &mut ui, &view, size);
        }
        let palette = ctx.memory(|x| x.area_rect(Id::new("sb_sandbox_palette")));
        palette.unwrap().height()
    };
    let more = |tall: f32| height(vec2(1280.0, tall), &[37]) - height(vec2(1280.0, tall), &[]);
    let added: Vec<f32> = (0..=30).map(|x| more(480.0 + x as f32 * 20.0)).collect();
    assert_eq!(added[0], 0.0);
    assert!(*added.last().unwrap() > 40.0);
    assert!(added.iter().all(|&x| x == 0.0 || x > 40.0), "{added:?}");
}

/// Where the unit palette and the panel, open on the settings, are on a screen of `size`.
fn panels(size: Vec2) -> (Rect, Rect) {
    let ctx = context();
    let (mut ui, view) = busiest();
    ui.show_panel(Some(Panel::Settings));
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    let area = |id: &str| ctx.memory(|memory| memory.area_rect(Id::new(id))).unwrap();
    (area("sb_sandbox_palette"), area("sb_sandbox_inspector"))
}

#[test]
fn the_palette_stands_above_the_console_and_the_panel_above_the_command_card() {
    for (size, console_top, command_card_top) in [
        (vec2(1920.0, 1080.0), 700.0, 733.0),
        (vec2(1280.0, 720.0), 466.0, 488.0),
        (vec2(1024.0, 640.0), 414.0, 434.0),
    ] {
        let (palette, panel) = panels(size);
        assert!(palette.bottom() <= console_top, "{size:?}: {palette:?}");
        assert!(palette.left() >= 0.0);
        assert!(
            !palette.intersects(panel),
            "{size:?}: {palette:?} {panel:?}"
        );
        assert!(panel.right() <= size.x, "{size:?}: {panel:?}");
        assert!(panel.top() >= 46.0 * size.y / 1080.0, "{size:?}: {panel:?}");
        assert!(panel.bottom() <= command_card_top, "{size:?}: {panel:?}");
    }
}

#[test]
fn a_scenario_is_made_with_the_palette_out_and_a_demo_opens_with_only_the_bar_up() {
    const IDS: [&str; 3] = [
        "sb_sandbox_bar",
        "sb_sandbox_palette",
        "sb_sandbox_inspector",
    ];
    let up = |view: &SandboxView| {
        let (_, rects) = drawn(view, SCREEN, &IDS);
        [0, 1, 2].map(|x| rects[x].is_some())
    };
    for paused in [true, false] {
        for (_, mut view) in [on_setup(), busiest()] {
            view.paused = paused;
            assert_eq!(up(&view), [true, true, false]);
            view.selection = Some(selected(1));
            assert_eq!(up(&view), [true, true, true]);
            // Selecting units while the map is only played puts nothing up.
            view.demo = true;
            assert_eq!(up(&view), [true, false, false]);
        }
    }
}

#[test]
fn the_units_are_put_out_and_away_from_the_bar() {
    let ctx = context();
    let (mut ui, mut view) = demo();
    view.selection = Some(selected(0));
    let press = |ui: &mut SandboxUi| {
        let id = Id::new(("sb_sandbox_chip", Icon::Units));
        click(&view, ui, SCREEN, |ctx| widget(ctx, id));
    };
    press(&mut ui);
    frame(&ctx, &mut ui, &view, SCREEN);
    assert!(area(&ctx, "sb_sandbox_palette").is_some());
    assert!(area(&ctx, "sb_sandbox_inspector").is_some());
    ui.take_in_hand(Some((37, 1)));
    press(&mut ui);
    assert!(!ui.palette.is_out(&view));
    assert_eq!(ui.palette.unit, None);
}

#[test]
fn a_demo_has_the_scenario_in_its_menu_until_there_is_one() {
    let (mut ui, mut view) = demo();
    view.scenario_draft = Some(ScenarioDraftView::default());
    assert_eq!(chip_width(&view, SCREEN, Icon::Scenario), None);
    assert_eq!(
        click_more(&mut ui, &view, MoreRow::Scenario),
        Some(Vec::new())
    );
    assert_eq!(ui.panel, Some(Panel::Scenario(Page::Front)));
    assert!(ui.scenario_on_bar(&view));
    ui.show_panel(None);
    assert!(!ui.scenario_on_bar(&view));
    view.scenario_draft = Some(draft());
    assert!(ui.scenario_on_bar(&view));
}

/// A Zergling of `owner`'s, selected.
fn selected(owner: u8) -> SelectionView {
    SelectionView {
        count: 1,
        name: Some("Zergling".into()),
        icon: None,
        owner,
        unit_type: Some(37),
        hit_points: 35,
        max_hit_points: 35,
        order: Some(OrderView::Idle),
    }
}

#[test]
fn escape_lets_go_of_the_unit_then_the_page_then_the_panel() {
    let (mut ui, mut view) = on_setup();
    view.scenario_draft = Some(draft());
    ui.remember(&view);
    ui.show_panel(Some(Panel::Scenario(Page::Fails)));
    ui.palette.unit = Some(37);
    assert!(ui.escape());
    assert_eq!(ui.palette.unit, None);
    assert_eq!(ui.panel, Some(Panel::Scenario(Page::Fails)));
    assert!(ui.escape());
    assert_eq!(ui.panel, Some(Panel::Scenario(Page::Front)));
    assert!(ui.escape());
    assert_eq!(ui.panel, None);
    assert!(!ui.escape());
}

#[test]
fn hiding_lets_go_of_everything_and_draws_only_the_reminder() {
    let ctx = context();
    let (mut ui, view) = on_setup();
    ui.palette.unit = Some(37);
    ui.menu = Some(BarMenu::Save);
    ui.toggle_hidden();
    assert_eq!(ui.palette.unit, None);
    assert_eq!(ui.menu, None);
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(out.hit_rects.len(), 1);
    assert!(out.commands.is_empty());
}

#[test]
fn keys_between_frames_go_out_with_the_next_frame() {
    let ctx = context();
    let (mut ui, mut view) = busiest();
    view.paused = false;
    frame(&ctx, &mut ui, &view, SCREEN);
    ui.toggle_paused();
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(out.commands, [SandboxCommand::SetPaused(true)]);
    assert!(frame(&ctx, &mut ui, &view, SCREEN).commands.is_empty());
}

#[test]
fn delete_and_pause_work_on_the_setup_and_after_it_paused_or_running() {
    for (_, mut view) in [on_setup(), busiest()] {
        for paused in [true, false] {
            view.paused = paused;
            let ctx = context();
            let mut ui = SandboxUi::default();
            frame(&ctx, &mut ui, &view, SCREEN);
            assert!(ui.remove_selection());
            ui.toggle_paused();
            let out = frame(&ctx, &mut ui, &view, SCREEN);
            assert_eq!(
                out.commands,
                [
                    SandboxCommand::RemoveSelection,
                    SandboxCommand::SetPaused(!paused)
                ]
            );
        }
    }
}

#[test]
fn delete_is_the_games_while_a_scenario_is_played_or_recorded() {
    let (mut ui, view) = playing(true);
    ui.remember(&view);
    assert!(!ui.remove_selection());
    let (mut ui, view) = recording();
    ui.remember(&view);
    assert!(!ui.remove_selection());
}

#[test]
fn placing_ends_with_the_power_it_needs() {
    let (mut ui, mut view) = on_setup();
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

/// A Zergling in hand on a drawn 1080p screen, with the pointer at `at`.
fn placing_at(at: egui::Pos2) -> (Context, SandboxUi, SandboxView) {
    let ctx = context();
    let (mut ui, view) = on_setup();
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
    // On the bar itself, clear of its controls.
    let bar = area(&ctx, "sb_sandbox_bar").expect("the bar");
    let on_bar = bar.left_center() + vec2(3.0, 0.0);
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
fn running_the_game_keeps_the_unit_in_hand_and_what_takes_the_palette_away_lets_go_of_it() {
    for (command, kept) in [
        (SandboxCommand::SetPaused(false), true),
        (SandboxCommand::Restart, true),
        (SandboxCommand::StartFromHere, true),
        (SandboxCommand::Record, false),
        (SandboxCommand::Session(SessionCommand::Try), false),
    ] {
        let (mut ui, _) = on_setup();
        ui.palette.unit = Some(37);
        ui.issue(command.clone());
        assert_eq!(ui.palette.unit.is_some(), kept, "{command:?}");
        assert_eq!(ui.pending, [command]);
    }
}

#[test]
fn the_unit_in_hand_is_placed_while_the_game_runs() {
    let at = pos2(700.0, 300.0);
    let (ctx, mut ui, _) = placing_at(at);
    let (_, mut view) = busiest();
    view.paused = false;
    let events = vec![button(at, PointerButton::Primary, true)];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    let placed = SandboxCommand::Spawn {
        unit_id: 37,
        owner: 0,
        count: 1,
        at,
    };
    assert_eq!(out.commands, [placed]);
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
            assert!(roster(race, buildings).len() <= 24, "{race:?} {buildings}");
        }
    }
}

#[test]
fn a_race_word_every_unit_shares_is_left_off() {
    let units = spawn_units(|id| {
        let race = match id {
            0..=34 | 58 | 106..=125 => "Terran",
            37..=47 | 62 | 103 | 131..=146 => "Zerg",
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
fn running_a_map_that_cant_go_back_says_so() {
    for command in [SandboxCommand::SetPaused(false), SandboxCommand::StepFrame] {
        let (mut ui, mut view) = on_setup();
        view.state_unavailable = Some(StateUnavailable::EudTriggers);
        ui.remember(&view);
        ui.issue(command.clone());
        assert!(ui.toast.is_some());

        let (mut ui, view) = on_setup();
        ui.remember(&view);
        ui.issue(command);
        assert!(ui.toast.is_none());
    }
    // Once it runs there is nothing left to say it of.
    let (mut ui, mut view) = busiest();
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    ui.remember(&view);
    ui.issue(SandboxCommand::SetPaused(false));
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

/// Opens the bar's menu and clicks `row` in it, returning the commands that asks for, or `None` if
/// the menu has no such row.
fn click_more(ui: &mut SandboxUi, view: &SandboxView, row: MoreRow) -> Option<Vec<SandboxCommand>> {
    ui.open_more();
    let mut there = true;
    let commands = click(view, ui, SCREEN, |ctx| {
        let response = ctx.read_response(more_row_id(row));
        there = response.is_some();
        response.map_or(pos2(0.0, 0.0), |x| x.rect.center())
    });
    there.then_some(commands)
}

/// What a click on `row` of the bar's menu asks for in `view`.
fn asked_by_more(view: &SandboxView, row: MoreRow) -> Option<Vec<SandboxCommand>> {
    click_more(&mut SandboxUi::default(), view, row)
}

#[test]
fn start_from_here_can_be_picked_once_the_game_has_run_on_from_its_setup() {
    let (_, view) = busiest();
    assert_eq!(
        asked_by_more(&view, MoreRow::StartFromHere),
        Some(vec![SandboxCommand::StartFromHere])
    );
    let (_, view) = on_setup();
    assert_eq!(asked_by_more(&view, MoreRow::StartFromHere), Some(vec![]));
}

#[test]
fn a_restart_point_is_confirmed_once_the_game_stands_on_it() {
    let mut ui = SandboxUi::default();
    let (_, running) = busiest();
    click_more(&mut ui, &running, MoreRow::StartFromHere);
    ui.remember(&running);
    assert!(ui.toast.is_none(), "the game hasn't got there yet");
    let (_, view) = on_setup();
    ui.remember(&view);
    assert_eq!(
        ui.toast.as_ref().map(|x| x.text.as_str()),
        Some("Restart now comes back here.")
    );
    ui.toast = None;
    ui.remember(&view);
    assert!(ui.toast.is_none(), "it is confirmed once");
}

#[test]
fn restart_is_a_chip_and_a_key_once_there_is_a_setup_to_go_back_to() {
    let (_, view) = busiest();
    assert_eq!(
        click_chip(&view, Icon::Restart),
        Some(vec![SandboxCommand::Restart])
    );
    let (taken, out) = keyed(&view, &[(egui::Key::F5, Modifiers::NONE)]);
    assert_eq!(taken, [true]);
    assert_eq!(out.commands, [SandboxCommand::Restart]);

    let (_, view) = on_setup();
    assert_eq!(click_chip(&view, Icon::Restart), Some(vec![]), "disabled");
    let (taken, out) = keyed(&view, &[(egui::Key::F5, Modifiers::NONE)]);
    assert_eq!(taken, [false]);
    assert_eq!(out.commands, []);
}

#[test]
fn checking_walls_turns_on_and_off_paused_or_running() {
    for paused in [true, false] {
        for (_, mut view) in [on_setup(), busiest(), demo()] {
            view.paused = paused;
            assert_eq!(
                asked_by_more(&view, MoreRow::Walls),
                Some(vec![SandboxCommand::CheckWalls(true)])
            );
            view.walls = Some(Vec::new());
            assert_eq!(
                asked_by_more(&view, MoreRow::Walls),
                Some(vec![SandboxCommand::CheckWalls(false)])
            );
            view.can_check_walls = false;
            assert_eq!(asked_by_more(&view, MoreRow::Walls), Some(vec![]));
        }
    }
}

#[test]
fn the_pointer_over_a_gap_lists_the_units_that_fit() {
    let (mut ui, mut view) = on_setup();
    let middle = pos2(SCREEN.x * 0.5, SCREEN.y * 0.4);
    view.walls = Some(vec![WallView {
        from: middle - vec2(20.0, 0.0),
        to: middle + vec2(20.0, 0.0),
        fits: vec![37, 0, 65],
        open: false,
    }]);
    let ctx = context();
    let mut listed = |at| {
        ctx.begin_pass(RawInput {
            screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), SCREEN)),
            events: vec![Event::PointerMoved(at)],
            ..Default::default()
        });
        ui.frame(&ctx, &view, None);
        let list = LayerId::new(Order::Foreground, Id::new("sb_sandbox_walls_list"));
        let listed = ctx.graphics(|x| x.get(list).is_some_and(|x| !x.is_empty()));
        ctx.end_pass().textures_delta.clear();
        listed
    };
    assert!(!listed(middle + vec2(0.0, 80.0)));
    assert!(listed(middle));
}

#[test]
fn restarting_works_with_the_controls_hidden() {
    let (mut ui, view) = busiest();
    let ctx = context();
    frame(&ctx, &mut ui, &view, SCREEN);
    ui.toggle_hidden();
    assert!(ui.scenario_key(egui::Key::F5, Modifiers::NONE));
    assert!(!ui.scenario_key(egui::Key::Space, Modifiers::NONE));
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(out.commands, [SandboxCommand::Restart]);
}

#[test]
fn stepping_needs_the_game_paused_and_leaves_the_menu_open_to_step_again() {
    let (mut ui, mut view) = on_setup();
    let step = Some(vec![SandboxCommand::StepFrame]);
    assert_eq!(click_more(&mut ui, &view, MoreRow::Step), step);
    assert_eq!(ui.menu, Some(BarMenu::More));
    view.paused = false;
    assert_eq!(asked_by_more(&view, MoreRow::Step), Some(vec![]));
}

#[test]
fn a_demo_is_saved_from_its_menu_which_the_question_hangs_from() {
    let (mut ui, view) = demo();
    assert_eq!(click_more(&mut ui, &view, MoreRow::Save), Some(Vec::new()));
    assert_eq!(ui.menu, Some(BarMenu::SaveFrom { as_new: false }));
    let start = Id::new(("sb_sandbox_save_from", true));
    let commands = click(&view, &mut ui, SCREEN, |ctx| widget(ctx, start));
    let saved = SandboxCommand::SaveScenario {
        as_new: false,
        from: SaveFrom::Start,
    };
    assert_eq!(commands, [saved]);
}

/// The commands sent and what hangs open under the bar after Save, `choice` clicked in the menu it
/// opens, if any.
fn save(view: &SandboxView, choice: Option<SaveFrom>) -> (Vec<SandboxCommand>, Option<BarMenu>) {
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, view, SCREEN);
    let mut asked = Vec::new();
    ui.ask_save(view, false, &mut asked);
    if let Some(from) = choice {
        asked.extend(click(view, &mut ui, SCREEN, |ctx| {
            widget(
                ctx,
                Id::new(("sb_sandbox_save_from", from == SaveFrom::Start)),
            )
        }));
    }
    (asked, ui.menu)
}

#[test]
fn a_save_of_the_setup_asks_nothing_and_one_after_it_asks_which_position() {
    let saved = |from| SandboxCommand::SaveScenario {
        as_new: false,
        from,
    };
    let (_, view) = on_setup();
    assert_eq!(save(&view, None), (vec![saved(SaveFrom::Moment)], None));

    let (_, view) = busiest();
    let asking = Some(BarMenu::SaveFrom { as_new: false });
    assert_eq!(save(&view, None), (vec![], asking));
    for from in [SaveFrom::Start, SaveFrom::Moment] {
        assert_eq!(save(&view, Some(from)), (vec![saved(from)], None));
    }

    // With no start kept, there is only the one to save.
    let (_, mut view) = busiest();
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert_eq!(save(&view, None), (vec![saved(SaveFrom::Moment)], None));
}

#[test]
fn a_map_that_cant_go_back_neither_restarts_nor_starts_from_here() {
    let (_, mut view) = busiest();
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert_eq!(click_chip(&view, Icon::Restart), Some(vec![]), "disabled");
    assert_eq!(asked_by_more(&view, MoreRow::StartFromHere), Some(vec![]));
    let (taken, out) = keyed(&view, &[(egui::Key::F5, Modifiers::NONE)]);
    assert_eq!(taken, [false]);
    assert_eq!(out.commands, []);
}

/// A take being recorded.
fn recording() -> (SandboxUi, SandboxView) {
    let (ui, mut view) = busiest();
    view.scenario_draft = Some(ScenarioDraftView {
        recording: true,
        ..draft()
    });
    (ui, view)
}

#[test]
fn a_take_being_recorded_has_only_what_one_run_needs() {
    let (_, view) = recording();
    for icon in [Icon::Restart, Icon::Units, Icon::Cheats, Icon::Scenario] {
        assert_eq!(click_chip(&view, icon), None, "{icon:?}");
    }
    for row in [MoreRow::StartFromHere, MoreRow::Walls] {
        assert_eq!(asked_by_more(&view, row), None, "{row:?}");
    }
    let (_, rects) = drawn(&view, SCREEN, &["sb_sandbox_palette"]);
    assert_eq!(rects[0], None);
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
fn the_scenario_bar_fits_the_band_in_every_mode_and_at_every_size() {
    for mode in MODES {
        for size in [
            vec2(1920.0, 1080.0),
            vec2(1280.0, 720.0),
            vec2(1024.0, 640.0),
        ] {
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
fn a_hint_for_something_below_the_screen_stands_clear_of_the_strip_of_keys() {
    for size in [
        vec2(1920.0, 1080.0),
        vec2(1280.0, 720.0),
        vec2(1024.0, 640.0),
    ] {
        let mut view = session_view(ScenarioMode::Watch);
        let session = view.session.as_mut().unwrap();
        session.moments[0].marks = vec![MarkView::Ring {
            units: vec![(pos2(size.x * 0.5, size.y * 3.0), 14.0)],
        }];
        let (_, rects) = drawn(
            &view,
            size,
            &["sb_scenario_moment_card", "sb_scenario_keys"],
        );
        let (hint, keys) = (rects[0].unwrap(), rects[1].unwrap());
        assert!(
            hint.bottom() <= keys.top(),
            "{size:?}: {hint:?} over {keys:?}"
        );
    }
}

#[test]
fn a_played_scenario_draws_none_of_the_setups_controls() {
    for mode in MODES {
        let (_, rects) = drawn(
            &session_view(mode),
            vec2(1920.0, 1080.0),
            &["sb_sandbox_bar", "sb_sandbox_palette"],
        );
        assert_eq!(rects, [None, None], "{mode:?}");
    }
}

#[test]
fn the_opening_and_the_result_stand_in_the_world_clear_of_the_console_and_the_goals() {
    // Also while the example run is got ready, with watching asked for and waiting on it.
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
fn the_levels_fit_their_page_at_both_sizes() {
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
            let (mut ui, view) = making(Some(draft));
            ui.show_panel(Some(Panel::Scenario(Page::Levels)));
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

/// A game on its setup that `draft` is made of.
fn making(draft: Option<ScenarioDraftView>) -> (SandboxUi, SandboxView) {
    let (ui, mut view) = on_setup();
    view.scenario_draft = draft;
    (ui, view)
}

#[test]
fn a_game_is_a_scenario_once_it_is_saved_or_has_a_part_of_one() {
    let (_, view) = making(Some(ScenarioDraftView::default()));
    assert!(!bar::is_authored(&view));
    let (_, mut view) = making(Some(ScenarioDraftView::default()));
    view.scenario.name = Some("Mutas".into());
    assert!(bar::is_authored(&view));
    let areas_only = ScenarioDraftView {
        areas: made().areas,
        ..ScenarioDraftView::default()
    };
    for draft in [draft(), areas_only] {
        assert!(bar::is_authored(&making(Some(draft)).1));
    }
}

#[test]
fn the_scenario_opens_on_its_goals_with_a_row_for_every_other_part() {
    let (mut ui, view) = making(Some(made()));
    click(&view, &mut ui, SCREEN, |ctx| {
        widget(ctx, Id::new(("sb_sandbox_chip", Icon::Scenario)))
    });
    assert_eq!(ui.panel, Some(Panel::Scenario(Page::Front)));
    for page in [
        Page::Fails,
        Page::Areas,
        Page::Levels,
        Page::Computers,
        Page::ExampleRun,
    ] {
        ui.show_panel(Some(Panel::Scenario(Page::Front)));
        // Tall enough that no row is scrolled away.
        let size = vec2(1920.0, 1440.0);
        click(&view, &mut ui, size, |ctx| {
            widget(ctx, Id::new(("sb_scenario_page", page)))
        });
        assert_eq!(ui.panel, Some(Panel::Scenario(page)));
    }
}

#[test]
fn try_it_is_there_only_once_the_scenario_has_something_to_pass() {
    let can_try = |view: &SandboxView| inspector::can_try(&SandboxUi::default(), view);
    let mut losses_only = draft();
    losses_only.goals.retain(|x| !x.pass);
    for draft in [None, Some(ScenarioDraftView::default()), Some(losses_only)] {
        assert!(!can_try(&making(draft).1));
    }
    let (_, mut view) = making(Some(draft()));
    assert!(can_try(&view));
    view.mode = Mode::Run;
    assert!(can_try(&view), "also from after 0:00");
    // There is no way back from an attempt here.
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert!(!can_try(&view));
}

/// A scenario being tried, from its setup (`from_builder`) or in a game started to play it.
fn playing(from_builder: bool) -> (SandboxUi, SandboxView) {
    let (ui, mut view) = making(Some(draft()));
    view.mode = match from_builder {
        true => Mode::Scenario,
        false => Mode::Run,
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
fn esc_goes_back_to_the_setup_only_from_a_scenario_tried_from_it() {
    let ctx = context();
    let size = vec2(1920.0, 1080.0);
    let (mut ui, view) = playing(true);
    frame(&ctx, &mut ui, &view, size);
    assert!(ui.escape());
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(out.commands.contains(&SandboxCommand::BackToSetup));

    let (mut ui, view) = playing(false);
    frame(&ctx, &mut ui, &view, size);
    assert!(!ui.escape());
    let out = frame(&ctx, &mut ui, &view, size);
    assert!(out.commands.is_empty(), "{:?}", out.commands);
}

#[test]
fn the_way_back_to_the_setup_is_there_once_the_game_left_one_it_can_go_back_to() {
    assert!(!on_setup().1.can_go_back());
    assert!(busiest().1.can_go_back());
    assert!(playing(true).1.can_go_back());
    assert!(!playing(false).1.can_go_back());
    let (_, mut view) = busiest();
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert!(!view.can_go_back());
}

#[test]
fn esc_puts_the_result_away_before_it_goes_back_to_the_setup() {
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
    assert_eq!(out.commands, [SandboxCommand::BackToSetup]);
}

#[test]
fn esc_lets_go_of_a_goal_being_set_up_before_the_panel() {
    let (mut ui, view) = making(Some(draft()));
    ui.remember(&view);
    ui.show_panel(Some(Panel::Scenario(Page::Front)));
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
    assert_eq!(ui.panel, Some(Panel::Scenario(Page::Front)));
    assert!(ui.escape());
    assert_eq!(ui.panel, None);
}

#[test]
fn every_page_fits_its_panel_at_every_size() {
    let pages = [
        Page::Front,
        Page::Fails,
        Page::Areas,
        Page::Levels,
        Page::Computers,
        Page::ExampleRun,
    ];
    let panels = pages.map(Panel::Scenario).into_iter();
    for panel in panels.chain([Panel::Settings]) {
        for size in [
            vec2(1024.0, 640.0),
            vec2(1280.0, 720.0),
            vec2(1920.0, 1080.0),
        ] {
            let ctx = context();
            let (mut ui, view) = making(Some(made()));
            ui.show_panel(Some(panel));
            frame(&ctx, &mut ui, &view, size);
            frame(&ctx, &mut ui, &view, size);
            let what = format!("{panel:?}");
            assert_inspector_fits(&ctx, size, &what);
            let inspector = area(&ctx, "sb_sandbox_inspector").unwrap();
            let (origin, _) = inspector::place(Rect::from_min_size(pos2(0.0, 0.0), size));
            assert_eq!(inspector.min, origin, "{size:?} {what}");
        }
    }
}

#[test]
fn the_settings_step_a_players_minerals_and_give_them_upgrades() {
    // Tall enough that nothing is scrolled away.
    let size = vec2(1920.0, 1440.0);
    let (mut ui, mut view) = on_setup();
    let zergling_speed = Research::Upgrade(27);
    view.research = vec![ResearchView {
        research: zergling_speed,
        name: "Metabolic Boost".into(),
        icon: ProductionIcon {
            texture: None,
            index: 0,
            size: None,
            margin: 0.0,
            wireframe: None,
        },
    }];
    assert_eq!(ui.research_race(), None);
    ui.show_panel(Some(Panel::Settings));
    click(&view, &mut ui, size, |ctx| {
        widget(ctx, Id::new(("sb_sandbox_upgrades", 1u8)))
    });
    assert_eq!(
        ui.research_race(),
        Some(SpawnRace::Zerg),
        "the player's own"
    );
    let commands = click(&view, &mut ui, size, |ctx| {
        widget(ctx, Id::new(("sb_sandbox_research", zergling_speed)))
    });
    let set = |level| SandboxCommand::SetResearch {
        player: 1,
        research: zergling_speed,
        level,
    };
    assert_eq!(commands, [set(1)]);
    // At its most, a click takes it back.
    view.players[1].research.levels[27] = 1;
    let commands = click(&view, &mut ui, size, |ctx| {
        widget(ctx, Id::new(("sb_sandbox_research", zergling_speed)))
    });
    assert_eq!(commands, [set(0)]);
    ui.show_panel(None);
    assert_eq!(ui.research_race(), None);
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

/// A scenario being made, with its areas, an example run and moments along it.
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

/// The setup with the example run of [`made`] looked over, at `run_frame`.
fn previewing(run_frame: u32) -> (SandboxUi, SandboxView) {
    let (mut ui, mut view) = making(Some(made()));
    ui.show_panel(Some(EXAMPLE_RUN));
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

const EXAMPLE_RUN: Panel = Panel::Scenario(Page::ExampleRun);

fn area(ctx: &Context, id: &str) -> Option<Rect> {
    ctx.memory(|memory| memory.area_rect(Id::new(id)))
}

#[test]
fn the_example_runs_page_opens_the_run_to_look_over_once() {
    let ctx = context();
    let (mut ui, view) = making(Some(made()));
    ui.show_panel(Some(EXAMPLE_RUN));
    let preview = SandboxCommand::Session(SessionCommand::Preview);
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert!(out.commands.contains(&preview), "{:?}", out.commands);
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert!(!out.commands.contains(&preview), "{:?}", out.commands);

    // Only on the setup the run starts from.
    let ctx = context();
    let (mut ui, mut view) = making(Some(made()));
    view.mode = Mode::Run;
    ui.show_panel(Some(EXAMPLE_RUN));
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert!(out.commands.is_empty(), "{:?}", out.commands);
}

#[test]
fn the_run_looked_over_keeps_the_controls_up_until_its_page_is_put_away() {
    let ctx = context();
    for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
        let (mut ui, view) = previewing(300);
        frame(&ctx, &mut ui, &view, size);
        let out = frame(&ctx, &mut ui, &view, size);
        assert!(out.commands.is_empty(), "{:?}", out.commands);
        let bar = area(&ctx, "sb_sandbox_bar").expect("the bar");
        let strip = area(&ctx, "sb_sandbox_reference_strip").expect("the strip");
        let inspector = area(&ctx, "sb_sandbox_inspector").expect("the panel");
        assert!(
            strip.top() >= bar.bottom(),
            "{size:?}: {strip:?} under {bar:?}"
        );
        assert!(
            strip.right() <= inspector.left(),
            "{size:?}: {strip:?} beside {inspector:?}"
        );
        ui.show_panel(None);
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
    let (mut ui, view) = previewing(300);
    frame(&ctx, &mut ui, &view, SCREEN);
    assert!(ui.scenario_key(egui::Key::R, egui::Modifiers::ALT));
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert!(
        !out.commands.contains(&SandboxCommand::Record),
        "{:?}",
        out.commands
    );
    assert!(ui.escape(), "Esc keeps the run");
    assert_eq!(ui.panel, Some(EXAMPLE_RUN));

    let (mut ui, mut view) = making(Some(ScenarioDraftView {
        can_record: true,
        ..made()
    }));
    view.scenario_draft.as_mut().unwrap().reference_frames = None;
    ui.show_panel(Some(EXAMPLE_RUN));
    frame(&ctx, &mut ui, &view, SCREEN);
    assert!(ui.scenario_key(egui::Key::R, egui::Modifiers::ALT));
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert!(
        out.commands.contains(&SandboxCommand::Record),
        "{:?}",
        out.commands
    );
}

#[test]
fn esc_lets_go_of_the_moment_picked_before_the_page() {
    let ctx = context();
    let (mut ui, view) = previewing(240);
    ui.reference.pick_for_test(0);
    frame(&ctx, &mut ui, &view, SCREEN);
    assert!(ui.escape());
    assert_eq!(ui.panel, Some(EXAMPLE_RUN));
    assert!(ui.escape(), "Esc puts the page away");
    assert_eq!(ui.panel, Some(Panel::Scenario(Page::Front)));
}

#[test]
fn saving_while_the_run_is_looked_over_leaves_it_first() {
    let ctx = context();
    let (mut ui, view) = previewing(300);
    frame(&ctx, &mut ui, &view, SCREEN);
    let save = SandboxCommand::SaveScenario {
        as_new: false,
        from: SaveFrom::Start,
    };
    ui.issue(save.clone());
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(
        out.commands,
        [SandboxCommand::Session(SessionCommand::Leave), save]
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
fn the_example_run_warns_of_the_start_before_the_opponents() {
    let mut draft = made();
    assert_eq!(draft.stale_reference(), None);
    draft.reference_stale.goals = true;
    draft.reference_stale.opponents = true;
    let opponents = draft.stale_reference().unwrap();
    assert!(opponents.contains("recorded sides"), "{opponents}");
    draft.reference_stale.position = true;
    let start = draft.stale_reference().unwrap();
    assert!(start.contains("The start changed"), "{start}");
}

#[test]
fn the_take_being_recorded_names_who_it_records() {
    let (_, mut view) = making(Some(made()));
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
fn a_recorded_side_fits_the_panel_at_1024_by_640() {
    let size = vec2(1024.0, 640.0);
    for then in [SideEnd::Stay, SideEnd::AttackMoveTo(0), SideEnd::Hunt] {
        let ctx = context();
        let mut draft = made();
        draft.sides[0].then = then;
        let (mut ui, view) = making(Some(draft));
        ui.show_panel(Some(COMPUTERS));
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        assert_inspector_fits(&ctx, size, &format!("{then:?}"));
    }
}

const COMPUTERS: Panel = Panel::Scenario(Page::Computers);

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
                center: Some(pos2(900.0, 420.0)),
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
                center: Some(pos2(1000.0, 460.0)),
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

/// Draws `view` until all of it has settled, then presses and lets go of the primary button at the
/// screen point where `target` says, over two more frames. Returns the commands those two frames
/// sent.
fn click(
    view: &SandboxView,
    ui: &mut SandboxUi,
    size: Vec2,
    target: impl FnOnce(&Context) -> egui::Pos2,
) -> Vec<SandboxCommand> {
    let ctx = context();
    for _ in 0..3 {
        frame(&ctx, ui, view, size);
    }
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
        let (mut ui, view) = making(Some(ruled()));
        ui.show_panel(Some(COMPUTERS));
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        assert_inspector_fits(&ctx, size, "the computers with a side's groups");
        assert!(
            area(&ctx, "sb_sandbox_orders_strip").is_none(),
            "no strip with no group open"
        );
    }
    let size = vec2(1920.0, 1440.0);
    let row = Id::new(("sb_rules_group", (1u8, 1usize)));
    let (mut ui, mut view) = making(Some(ruled()));
    ui.show_panel(Some(COMPUTERS));
    let commands = click(&view, &mut ui, size, |ctx| widget(ctx, row));
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::OpenGroup(Some((1, 1))))]
    );

    // A group is of the units of the setup.
    view.mode = Mode::Run;
    let ctx = context();
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    assert!(ctx.read_response(row).is_none());
}

#[test]
fn a_side_following_simple_rules_with_no_groups_fits_its_page() {
    let mut draft = ruled();
    draft.sides[0].groups.clear();
    let ctx = context();
    let size = vec2(1024.0, 640.0);
    let (mut ui, view) = making(Some(draft));
    ui.show_panel(Some(COMPUTERS));
    frame(&ctx, &mut ui, &view, size);
    frame(&ctx, &mut ui, &view, size);
    assert_inspector_fits(&ctx, size, "a side with no groups");
}

#[test]
fn a_selection_of_any_players_can_be_removed() {
    for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
        for owner in [0, 1, NEUTRAL_PLAYER] {
            let (mut ui, mut view) = making(Some(ruled()));
            view.selection = Some(selected(owner));
            let commands = click(&view, &mut ui, size, |ctx| {
                assert_inspector_fits(ctx, size, "a selection");
                // Remove stands along the panel's foot.
                let panel = area(ctx, "sb_sandbox_inspector").unwrap();
                pos2(panel.center().x, panel.bottom() - 28.0)
            });
            assert_eq!(commands, [SandboxCommand::RemoveSelection]);
        }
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
            let (mut ui, view) = making(Some(group_open()));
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
fn opening_a_page_no_group_is_reached_from_closes_the_group() {
    let ctx = context();
    for panel in [
        Panel::Settings,
        Panel::Scenario(Page::Areas),
        Panel::Scenario(Page::Levels),
        EXAMPLE_RUN,
    ] {
        let (mut ui, view) = making(Some(group_open()));
        frame(&ctx, &mut ui, &view, SCREEN);
        ui.show_panel(Some(panel));
        let out = frame(&ctx, &mut ui, &view, SCREEN);
        assert!(
            out.commands
                .contains(&scenario_edit(ScenarioEdit::OpenGroup(None))),
            "{panel:?}: {:?}",
            out.commands
        );
    }
    let (mut ui, view) = making(Some(group_open()));
    frame(&ctx, &mut ui, &view, SCREEN);
    ui.show_panel(Some(COMPUTERS));
    assert!(frame(&ctx, &mut ui, &view, SCREEN).commands.is_empty());
}

#[test]
fn an_open_groups_reaction_and_order_chips_ask_for_their_changes() {
    let size = vec2(1920.0, 1440.0);
    let (mut ui, view) = making(Some(group_open()));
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
    let (mut ui, view) = making(Some(group_open()));
    let commands = click(&view, &mut ui, size, |ctx| {
        widget(ctx, Id::new(("sb_rules_order", (1u8, 0usize), 2usize)))
    });
    assert_eq!(
        commands,
        [scenario_edit(ScenarioEdit::SelectOrder(Some(2)))]
    );
    let (mut ui, view) = making(Some(group_open()));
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
    let (mut ui, view) = making(Some(group_open()));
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
    let (mut ui, view) = making(Some(group_open()));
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
    let (mut ui, view) = making(Some(group_open()));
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
fn esc_lets_go_of_the_retreat_pick_then_the_group_then_the_page() {
    let ctx = context();
    let (mut ui, mut view) = making(Some(group_open()));
    ui.show_panel(Some(COMPUTERS));
    frame(&ctx, &mut ui, &view, SCREEN);
    ui.groups.pick_retreat_for_test();
    assert!(ui.escape(), "the retreat being picked");
    assert!(ui.escape(), "the group");
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(out.commands, [scenario_edit(ScenarioEdit::OpenGroup(None))]);
    view.scenario_draft = Some(ruled());
    frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(ui.panel, Some(COMPUTERS));
    assert!(ui.escape(), "the page");
    assert_eq!(ui.panel, Some(Panel::Scenario(Page::Front)));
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
