use egui::{
    Color32, Context, Event, Id, Modifiers, MouseWheelUnit, PointerButton, RawInput, Rect, Vec2,
    pos2, vec2,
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

/// A game as it opens, running.
fn demo() -> (SandboxUi, SandboxView) {
    let (ui, mut view) = busiest();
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
        for icon in [Icon::Restart, Icon::Units, Icon::Cheats] {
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
fn the_bar_names_its_controls_at_every_window_size_but_restart_on_the_narrowest() {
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
fn the_units_placed_last_are_listed_only_where_they_fit() {
    let height = |size: Vec2, recent: &[u16]| {
        let ctx = context();
        let (mut ui, view) = on_setup();
        ui.set_palette_out(true);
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
    ui.set_palette_out(true);
    ui.show_cheats(true);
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
fn a_selection_is_shown_only_while_the_palette_is_out() {
    let up = |view: &SandboxView, palette_out: bool| {
        let ctx = context();
        let mut ui = SandboxUi::default();
        ui.set_palette_out(palette_out);
        frame(&ctx, &mut ui, view, SCREEN);
        frame(&ctx, &mut ui, view, SCREEN);
        [
            "sb_sandbox_bar",
            "sb_sandbox_palette",
            "sb_sandbox_inspector",
        ]
        .map(|id| area(&ctx, id).is_some())
    };
    for (_, mut view) in [on_setup(), busiest(), demo()] {
        assert_eq!(up(&view, false), [true, false, false]);
        assert_eq!(up(&view, true), [true, true, false]);
        view.selection = Some(selected(1));
        assert_eq!(up(&view, false), [true, false, false]);
        assert_eq!(up(&view, true), [true, true, true]);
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
    assert!(!ui.palette.is_out());
    assert_eq!(ui.palette.unit, None);
}

/// A Zergling of `owner`'s, selected.
fn selected(owner: u8) -> SelectionView {
    SelectionView {
        count: 1,
        name: Some("Zergling".into()),
        icon: None,
        owner,
        hit_points: 35,
        max_hit_points: 35,
        order: Some(OrderView::Idle),
    }
}

#[test]
fn escape_lets_go_of_the_menu_then_the_unit_then_the_cheats() {
    let (mut ui, _) = on_setup();
    ui.show_cheats(true);
    ui.palette.unit = Some(37);
    ui.open_more();
    assert!(ui.escape());
    assert_eq!(ui.menu, None);
    assert_eq!(ui.palette.unit, Some(37));
    assert!(ui.escape());
    assert_eq!(ui.palette.unit, None);
    assert!(ui.cheats_open);
    assert!(ui.escape());
    assert!(!ui.cheats_open);
    assert!(!ui.escape());
}

#[test]
fn hiding_lets_go_of_everything_and_draws_only_the_reminder() {
    let ctx = context();
    let (mut ui, view) = on_setup();
    ui.palette.unit = Some(37);
    ui.menu = Some(BarMenu::More);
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
    ui.set_palette_out(true);
    ui.palette.unit = Some(37);
    for _ in 0..2 {
        frame_with(&ctx, &mut ui, &view, SCREEN, vec![Event::PointerMoved(at)]);
    }
    (ctx, ui, view)
}

const SCREEN: Vec2 = vec2(1920.0, 1080.0);

/// The map pixel at the point `at` of a [`SCREEN`].
fn map_point(view: &SandboxView, at: egui::Pos2) -> (i32, i32) {
    let screen = Rect::from_min_size(pos2(0.0, 0.0), SCREEN);
    view.map_window.to_map(screen, at)
}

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
            at: map_point(&view, at),
            anywhere: false,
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
        at: map_point(&view, at),
        anywhere: false,
    };
    assert_eq!(out.commands, [placed]);
}

/// Rules that keep a building's top-left tile off the map's left 512 pixels.
fn off_the_left(_: u16, _: u8, at: (i32, i32)) -> BlockedTiles {
    let mut blocked = BlockedTiles::default();
    if at.0 < 512 {
        blocked.block(0, 0);
    }
    blocked
}

#[test]
fn a_building_goes_only_where_the_games_rules_let_it_unless_told_otherwise() {
    // Left of the map's 512th pixel, and right of it.
    let (refused, allowed) = (pos2(700.0, 300.0), pos2(1400.0, 300.0));
    let (ctx, mut ui, mut view) = placing_at(refused);
    view.units[0].is_building = true;
    view.units[0].footprint = (64, 64);
    view.building_rules = Some(off_the_left);
    let press = |ui: &mut SandboxUi, at| {
        let events = vec![
            Event::PointerMoved(at),
            button(at, PointerButton::Primary, true),
            button(at, PointerButton::Primary, false),
        ];
        frame_with(&ctx, ui, &view, SCREEN, events).commands
    };
    let spawn = |at, anywhere| SandboxCommand::Spawn {
        unit_id: 37,
        owner: 0,
        count: 1,
        at: map_point(&SandboxView::default(), at),
        anywhere,
    };
    assert_eq!(press(&mut ui, refused), []);
    assert!(ui.palette.recent.is_empty(), "nothing was placed");
    assert_eq!(press(&mut ui, allowed), [spawn(allowed, false)]);
    ui.palette.anywhere = true;
    assert_eq!(press(&mut ui, refused), [spawn(refused, true)]);
}

#[test]
fn a_unit_goes_anywhere_whatever_the_building_rules() {
    let at = pos2(700.0, 300.0);
    let (ctx, mut ui, mut view) = placing_at(at);
    view.building_rules = Some(off_the_left);
    let events = vec![button(at, PointerButton::Primary, true)];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert_eq!(out.commands.len(), 1);
}

#[test]
fn placing_anywhere_is_offered_where_there_are_rules_to_drop() {
    let (mut ui, mut view) = on_setup();
    ui.set_palette_out(true);
    let id = Id::new("sb_sandbox_place_anywhere");
    let ctx = context();
    for _ in 0..2 {
        frame(&ctx, &mut ui, &view, SCREEN);
    }
    assert!(ctx.read_response(id).is_none());
    view.building_rules = Some(off_the_left);
    for on in [true, false] {
        click(&view, &mut ui, SCREEN, |ctx| widget(ctx, id));
        assert_eq!(ui.palette.anywhere, on);
    }
}

#[test]
fn a_map_pixel_is_drawn_where_a_press_finds_it() {
    let screen = Rect::from_min_size(pos2(10.0, 20.0), SCREEN);
    let window = MapWindow {
        origin: (3136, 96),
        points_per_pixel: 2.25,
    };
    assert_eq!(window.to_map(screen, screen.min), (3136, 96));
    let at = (3425, 309);
    assert_eq!(window.to_map(screen, window.to_screen(screen, at)), at);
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

/// What the key that goes back to the setup asks for in `view`.
fn asked_by_restart_key(view: &SandboxView) -> Vec<SandboxCommand> {
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, view, SCREEN);
    ui.restart_key();
    frame(&ctx, &mut ui, view, SCREEN).commands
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
    assert_eq!(asked_by_restart_key(&view), [SandboxCommand::Restart]);

    let (_, view) = on_setup();
    assert_eq!(click_chip(&view, Icon::Restart), Some(vec![]), "disabled");
    assert_eq!(asked_by_restart_key(&view), []);
}

#[test]
fn restarting_works_with_the_controls_hidden() {
    let (mut ui, view) = busiest();
    let ctx = context();
    frame(&ctx, &mut ui, &view, SCREEN);
    ui.toggle_hidden();
    ui.restart_key();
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
fn a_map_that_cant_go_back_neither_restarts_nor_starts_from_here() {
    let (_, mut view) = busiest();
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert_eq!(click_chip(&view, Icon::Restart), Some(vec![]), "disabled");
    assert_eq!(asked_by_more(&view, MoreRow::StartFromHere), Some(vec![]));
    assert_eq!(asked_by_restart_key(&view), []);
}

#[test]
fn the_way_back_to_the_setup_is_there_once_the_game_left_one_it_can_go_back_to() {
    assert!(!on_setup().1.can_go_back());
    assert!(busiest().1.can_go_back());
    let (_, mut view) = busiest();
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert!(!view.can_go_back());
}

#[test]
fn the_cheats_fit_their_panel_at_every_size() {
    for size in [
        vec2(1024.0, 640.0),
        vec2(1280.0, 720.0),
        vec2(1920.0, 1080.0),
    ] {
        let ctx = context();
        let (mut ui, view) = busiest();
        ui.show_cheats(true);
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        assert_inspector_fits(&ctx, size, "the cheats");
    }
}

#[test]
fn a_press_sets_a_players_minerals_and_gas_to_the_amount_it_names() {
    let size = vec2(1920.0, 1440.0);
    let (mut ui, view) = on_setup();
    ui.show_cheats(true);
    // The last amount's button ends where the row of upgrades under it does.
    let commands = click(&view, &mut ui, size, |ctx| {
        let upgrades = ctx
            .read_response(Id::new(("sb_sandbox_upgrades", 1u8)))
            .expect("the player's upgrades")
            .rect;
        pos2(upgrades.right() - 20.0, upgrades.top() - 20.0)
    });
    let most = *RESOURCE_AMOUNTS.last().expect("an amount");
    assert_eq!(
        commands,
        [SandboxCommand::SetResources {
            player: 1,
            minerals: most,
            gas: most,
        }]
    );
}

#[test]
fn the_settings_give_a_player_upgrades() {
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
    ui.show_cheats(true);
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
    ui.show_cheats(false);
    assert_eq!(ui.research_race(), None);
}

fn area(ctx: &Context, id: &str) -> Option<Rect> {
    ctx.memory(|memory| memory.area_rect(Id::new(id)))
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
fn a_selection_of_any_players_can_be_removed() {
    for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
        for owner in [0, 1, NEUTRAL_PLAYER] {
            let (mut ui, mut view) = on_setup();
            ui.set_palette_out(true);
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
