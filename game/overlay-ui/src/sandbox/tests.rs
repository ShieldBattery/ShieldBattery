use egui::{
    Color32, Context, Event, Id, Modifiers, MouseWheelUnit, PointerButton, RawInput, Rect, Vec2,
    pos2, vec2,
};

use super::bar::{BAND_START, MoreRow, RESOURCES_WIDTH, chip_id, more_row_id};
use super::cheats::{Button, amount_id, button_id};
use super::icons::Icon;
use super::palette::{Tab, WHEEL_NOTCH, common_first_word, tab_id, tile_id};
use super::research::unit_upgrade_id;
use super::sides::{Side, side_id, square_id};
use super::strip::{GIVE_SQUARES, StripControl, strip_id};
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
        for (icon, named) in NAMED {
            assert!(
                chip_width(&view, size, icon).unwrap() > named,
                "{icon:?} is named"
            );
        }
    }
}

/// The bar's chips that can go unnamed, and a width only one with its name is over.
const NAMED: [(Icon, f32); 5] = [
    (Icon::Restart, 90.0),
    (Icon::Add, 80.0),
    (Icon::Delete, 60.0),
    (Icon::Cheats, 90.0),
    (Icon::Mining, 70.0),
];

/// How wide the bar's chip of `icon` is on a screen of `size`, if it has it.
fn chip_width(view: &SandboxView, size: Vec2, icon: Icon) -> Option<f32> {
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, view, size);
    frame(&ctx, &mut ui, view, size);
    ctx.read_response(chip_id(icon)).map(|x| x.rect.width())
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
fn the_least_needed_controls_lose_their_names_on_a_narrow_screen() {
    let (_, view) = demo();
    for (size, unnamed) in [
        (
            vec2(1280.0, 720.0),
            &[Icon::Restart, Icon::Delete, Icon::Cheats][..],
        ),
        (vec2(1600.0, 1200.0), &[Icon::Restart, Icon::Delete]),
        (vec2(1920.0, 1080.0), &[]),
    ] {
        for (icon, named) in NAMED {
            let width = chip_width(&view, size, icon).unwrap();
            assert_eq!(width <= named, unnamed.contains(&icon), "{size:?} {icon:?}");
        }
    }
}

/// A game of the person and seven enemies.
fn crowded() -> SandboxView {
    let (_, mut view) = busiest();
    view.players = (0..8)
        .map(|id| player(id, "Jormungand Brood of the North", id == 0))
        .collect();
    view
}

#[test]
fn everything_up_at_once_stands_clear_of_everything_else() {
    for (size, console_top) in [
        (vec2(1920.0, 1080.0), 700.0),
        (vec2(1728.0, 972.0), 630.0),
        (vec2(1280.0, 720.0), 482.0),
        (vec2(1024.0, 640.0), 430.0),
    ] {
        let ctx = context();
        let mut ui = SandboxUi::default();
        let mut view = crowded();
        let mut templar = selected(0);
        templar.shields = Some((40, 40));
        templar.energy = Some((50, 200));
        templar.upgrades = vec![unit_upgrade(5, 0, 3)];
        view.selection = Some(templar);
        ui.set_palette_out(true);
        ui.palette.pick_enemy(1);
        ui.show_cheats(true);
        for _ in 0..3 {
            frame(&ctx, &mut ui, &view, size);
        }
        let screen = Rect::from_min_size(pos2(0.0, 0.0), size);
        let places = [
            "sb_sandbox_bar",
            "sb_sandbox_palette",
            "sb_sandbox_cheats",
            "sb_sandbox_strip",
        ]
        .map(|id| (id, area(&ctx, id).unwrap_or_else(|| panic!("{id} is up"))));
        for (index, (id, place)) in places.iter().enumerate() {
            assert!(screen.contains_rect(*place), "{size:?} {id}: {place:?}");
            for (other, beside) in &places[index + 1..] {
                assert!(
                    !place.intersects(*beside),
                    "{size:?}: {id} at {place:?} is on {other} at {beside:?}"
                );
            }
        }
        let palette = places[1].1;
        assert!(palette.bottom() <= console_top, "{size:?}: {palette:?}");
    }
}

#[test]
fn a_selection_can_be_changed_only_while_the_palette_is_out() {
    let up = |view: &SandboxView, palette_out: bool| {
        let ctx = context();
        let mut ui = SandboxUi::default();
        ui.set_palette_out(palette_out);
        frame(&ctx, &mut ui, view, SCREEN);
        frame(&ctx, &mut ui, view, SCREEN);
        ["sb_sandbox_bar", "sb_sandbox_palette", "sb_sandbox_strip"]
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
fn the_units_are_put_out_and_away_from_the_bar_and_by_their_key() {
    let ctx = context();
    let (mut ui, view) = demo();
    let press = |ui: &mut SandboxUi| {
        click(&view, ui, SCREEN, |ctx| widget(ctx, chip_id(Icon::Add)));
    };
    press(&mut ui);
    frame(&ctx, &mut ui, &view, SCREEN);
    assert!(area(&ctx, "sb_sandbox_palette").is_some());
    ui.take_in_hand(Some((37, 1)));
    press(&mut ui);
    assert!(!ui.palette.is_out());
    assert_eq!(ui.hand, None);
    assert!(ui.key_pressed(Key::F8));
    assert!(ui.palette.is_out());
    ui.take_remover();
    assert!(ui.key_pressed(Key::F8));
    assert!(!ui.palette.is_out());
    assert_eq!(ui.hand, Some(Hand::Remover), "it is the bar's own");
}

/// A Zergling of `owner`'s, selected.
fn selected(owner: u8) -> SelectionView {
    SelectionView {
        count: 1,
        kinds: vec![(37, 1)],
        owner,
        hit_points: 35,
        max_hit_points: 35,
        shields: None,
        energy: None,
        upgrades: Vec::new(),
        resources: None,
    }
}

/// The upgrade `id` of the units selected, at `level` out of `most`.
fn unit_upgrade(id: u8, level: u8, most: u8) -> SelectedUpgradeView {
    SelectedUpgradeView {
        upgrade: id,
        name: "Ground Weapons".into(),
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

#[test]
fn escape_lets_go_of_the_menu_then_the_unit_then_the_panels() {
    let (mut ui, _) = on_setup();
    ui.set_palette_out(true);
    ui.show_cheats(true);
    ui.take_in_hand(Some((37, 1)));
    ui.open_more();
    assert!(ui.escape());
    assert_eq!(ui.menu, None);
    assert_eq!(ui.hand, Some(Hand::Unit(37)));
    assert!(ui.escape());
    assert_eq!(ui.hand, None);
    assert!(ui.cheats_open);
    assert!(ui.escape());
    assert!(!ui.cheats_open);
    assert!(ui.palette.is_out());
    assert!(ui.escape());
    assert!(!ui.palette.is_out());
    assert!(!ui.escape());
}

#[test]
fn hiding_lets_go_of_everything_and_leaves_only_the_way_back() {
    let ctx = context();
    let (mut ui, view) = on_setup();
    ui.take_in_hand(Some((37, 1)));
    ui.menu = Some(Menu::More);
    ui.hide();
    assert_eq!(ui.hand, None);
    assert_eq!(ui.menu, None);
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(out.hit_rects.len(), 1);
    assert!(out.commands.is_empty());
    click(&view, &mut ui, SCREEN, |ctx| {
        widget(ctx, chip_id(Icon::Hide))
    });
    assert!(!ui.is_hidden());
}

#[test]
fn the_keys_of_the_panels_bring_hidden_controls_back_with_the_panel_open() {
    let ctx = context();
    let (mut ui, view) = on_setup();
    ui.set_palette_out(true);
    ui.show_cheats(true);
    frame(&ctx, &mut ui, &view, SCREEN);
    for key in [Key::F8, Key::F9] {
        ui.hide();
        assert!(ui.key_pressed(key));
        assert!(!ui.is_hidden());
        assert!(ui.palette.is_out() && ui.cheats_open);
    }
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
            assert!(ui.key_pressed(Key::Delete));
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
    ui.take_in_hand(Some((37, 1)));
    view.can_spawn = false;
    ui.remember(&view);
    assert_eq!(ui.hand, None);
    ui.take_remover();
    ui.remember(&view);
    assert_eq!(ui.hand, Some(Hand::Remover));
    view.can_remove = false;
    ui.remember(&view);
    assert_eq!(ui.hand, None);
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
    ui.take_in_hand(Some((37, 1)));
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
    assert_eq!(ui.hand, Some(Hand::Unit(37)), "still in hand");
}

/// How many units each of the spawns in `commands` makes.
fn spawn_counts(commands: &[SandboxCommand]) -> Vec<u8> {
    commands
        .iter()
        .filter_map(|command| match command {
            SandboxCommand::Spawn { count, .. } => Some(*count),
            _ => None,
        })
        .collect()
}

#[test]
fn a_count_is_for_one_press_that_places_something() {
    let at = pos2(700.0, 300.0);
    let (ctx, mut ui, view) = placing_at(at);
    ui.take_in_hand(Some((37, 6)));
    let press = || {
        [
            button(at, PointerButton::Primary, true),
            button(at, PointerButton::Primary, false),
        ]
    };
    // Two presses in one frame, the second of which comes after the count is used up.
    let events = [press(), press()].concat();
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert_eq!(spawn_counts(&out.commands), [6, 1]);
    assert_eq!(ui.palette.count(), 1);
    assert_eq!(ui.hand, Some(Hand::Unit(37)), "still in hand");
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
    assert_eq!(ui.hand, None);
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
    ui.let_go();
    let events = vec![wheel(1.0, Modifiers::NONE)];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert_eq!(ui.palette.count(), 1);
    assert!(!out.wheel_rects.iter().any(|x| x.contains(at)));
}

#[test]
fn the_wheel_over_the_count_row_steps_it() {
    let (ctx, mut ui, view) = placing_at(pos2(700.0, 300.0));
    ui.let_go();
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
    ui.palette.set_count(2);
    assert_eq!(press(&mut ui, refused), []);
    assert_eq!(ui.palette.count(), 2, "for the next press to place");
    ui.palette.set_count(1);
    assert_eq!(press(&mut ui, refused), []);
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
fn what_is_neutral_goes_anywhere_with_nothing_to_turn_on() {
    let at = pos2(400.0, 300.0);
    let (ctx, mut ui, mut view) = placing_at(at);
    view.building_rules = Some(off_the_left);
    ui.palette.pick_side(Side::Neutral);
    ui.palette.list(37);
    let events = vec![button(at, PointerButton::Primary, true)];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    assert!(
        matches!(
            out.commands[..],
            [SandboxCommand::Spawn {
                owner: NEUTRAL_PLAYER,
                anywhere: true,
                ..
            }]
        ),
        "{:?}",
        out.commands
    );
    let id = Id::new("sb_sandbox_place_anywhere");
    assert!(ctx.read_response(id).is_none());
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
fn picking_whose_units_are_placed_lists_their_race() {
    let (_, mut view) = busiest();
    view.players.push(player(2, "Akilae Tribe", false));
    view.players[1].race = Some(SpawnRace::Terran);
    view.players[2].race = Some(SpawnRace::Protoss);
    let mut palette = Palette::default();
    let on = |palette: &Palette| (palette.owner(&view), palette.tab(&view));
    assert_eq!(on(&palette), (0, Tab::Race(SpawnRace::Zerg)));
    palette.pick_side(Side::Enemies);
    assert_eq!(on(&palette), (1, Tab::Race(SpawnRace::Terran)), "the first");
    palette.pick_enemy(2);
    assert_eq!(on(&palette), (2, Tab::Race(SpawnRace::Protoss)));
    palette.pick_side(Side::Neutral);
    assert_eq!(on(&palette), (NEUTRAL_PLAYER, Tab::Map));
    palette.pick_side(Side::Enemies);
    assert_eq!(on(&palette).0, 2, "the enemy picked last");
    let (_, mut alone) = busiest();
    alone.players.truncate(1);
    assert_eq!(palette.owner(&alone), 0, "with no enemy to place for");
}

#[test]
fn the_palette_offers_no_enemies_in_a_game_without_any() {
    let offered = |view: &SandboxView| {
        let ctx = context();
        let mut ui = SandboxUi::default();
        ui.set_palette_out(true);
        for _ in 0..2 {
            frame(&ctx, &mut ui, view, SCREEN);
        }
        [Side::You, Side::Enemies, Side::Neutral]
            .map(|side| ctx.read_response(side_id("palette", side)).is_some())
    };
    let (_, mut view) = busiest();
    assert_eq!(offered(&view), [true; 3]);
    view.players.truncate(1);
    assert_eq!(offered(&view), [true, false, true]);
}

#[test]
fn a_unit_stays_in_hand_only_while_it_is_listed() {
    let mut view = crowded();
    view.players[2].race = Some(SpawnRace::Protoss);
    let (mut ui, _) = on_setup();
    ui.set_palette_out(true);
    ui.palette.pick_enemy(3);
    let press = |ui: &mut SandboxUi, id| {
        click(&view, ui, SCREEN, |ctx| widget(ctx, id));
        ui.hand.clone()
    };
    let zergling = Some(Hand::Unit(37));
    assert_eq!(press(&mut ui, tile_id(37)), zergling);
    assert_eq!(press(&mut ui, square_id("palette", Some(4))), zergling);
    assert_eq!(ui.palette.owner(&view), 4);
    assert_eq!(press(&mut ui, square_id("palette", Some(2))), None);
    assert_eq!(press(&mut ui, tile_id(65)), Some(Hand::Unit(65)));
    assert_eq!(press(&mut ui, tile_id(65)), None, "a second click lets go");
    press(&mut ui, tile_id(65));
    let zerg = tab_id("palette", Tab::Race(SpawnRace::Zerg));
    assert_eq!(press(&mut ui, zerg), None);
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
}

#[test]
fn a_race_word_most_units_share_is_left_off() {
    let units = spawn_units(|id| {
        let name = match id {
            13 => "Vulture Spider Mine".to_string(),
            50 => "Infested Terran".to_string(),
            89.. if Tab::of(id) == Some(Tab::Map) => format!("Zerg Thing {id}"),
            _ => match Tab::of(id) {
                Some(Tab::Race(race)) => format!("{race:?} Unit {id}"),
                _ => String::new(),
            },
        };
        (name, None, (16, 16), false)
    });
    for unit in units {
        let expected = match unit.unit_id {
            13 => "Vulture Spider Mine",
            50 => "Infested Terran",
            id if Tab::of(id) == Some(Tab::Map) => "Zerg Thing",
            _ => "Unit ",
        };
        assert!(unit.name.starts_with(expected), "{}", unit.name);
    }
}

#[test]
fn only_a_word_most_names_start_with_and_go_on_from_is_shared() {
    assert_eq!(common_first_word(&["Marine", "Terran Ghost"]), None);
    assert_eq!(common_first_word(&["Zerg Drone", "Zerg "]), None);
    assert_eq!(
        common_first_word(&["Zerg Drone", "Infested Terran", "Zerg Lurker"]),
        Some("Zerg")
    );
}

/// Whether the bar's chip of `icon` is drawn for `view`, and the commands a click on it asks for.
fn click_chip(view: &SandboxView, icon: Icon) -> Option<Vec<SandboxCommand>> {
    let size = vec2(1920.0, 1080.0);
    let id = chip_id(icon);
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
    ui.key_pressed(Key::F7);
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
fn going_back_names_the_time_of_the_setup() {
    let mut view = SandboxView::default();
    assert_eq!(view.setup_time(), "0:00");
    view.setup_clock = 3254;
    assert_eq!(view.setup_time(), "2:16");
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
        ui.toast.as_ref().map(|x| x.notice),
        Some(Notice::RestartPointSet)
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
    ui.hide();
    ui.key_pressed(Key::F7);
    let out = frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(out.commands, [SandboxCommand::Restart]);
}

#[test]
fn stepping_needs_the_game_paused_and_leaves_the_menu_open_to_step_again() {
    let (mut ui, mut view) = on_setup();
    let step = Some(vec![SandboxCommand::StepFrame]);
    assert_eq!(click_more(&mut ui, &view, MoreRow::Step), step);
    assert_eq!(ui.menu, Some(Menu::More));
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

/// What clicking the widget `id` of the cheats asks for, on the side and enemy `ui` has them on.
fn click_in_cheats(ui: &mut SandboxUi, view: &SandboxView, id: Id) -> Vec<SandboxCommand> {
    ui.show_cheats(true);
    click(view, ui, SCREEN, |ctx| widget(ctx, id))
}

#[test]
fn the_cheats_change_what_the_person_has_until_the_enemies_are_picked() {
    let view = crowded();
    let mut ui = SandboxUi::default();
    let add = |player| SandboxCommand::AddResources {
        player,
        amount: RESOURCE_AMOUNTS[2],
    };
    let most = amount_id(2);
    assert_eq!(click_in_cheats(&mut ui, &view, most), [add(0)]);
    click_in_cheats(&mut ui, &view, side_id("cheats", Side::Enemies));
    assert_eq!(click_in_cheats(&mut ui, &view, most), [add(1)]);
    click_in_cheats(&mut ui, &view, square_id("cheats", Some(5)));
    assert_eq!(click_in_cheats(&mut ui, &view, most), [add(5)]);
    click_in_cheats(&mut ui, &view, square_id("cheats", None));
    let everyone: Vec<SandboxCommand> = (1..8).map(add).collect();
    assert_eq!(click_in_cheats(&mut ui, &view, most), everyone);
    click_in_cheats(&mut ui, &view, side_id("cheats", Side::You));
    assert_eq!(click_in_cheats(&mut ui, &view, most), [add(0)]);
}

#[test]
fn a_press_maxes_out_a_player_or_puts_back_what_they_started_with() {
    let (_, view) = busiest();
    let mut ui = SandboxUi::default();
    for (button, command) in [
        (Button::MaxOut, SandboxCommand::MaxOutResearch { player: 0 }),
        (
            Button::ResetResearch,
            SandboxCommand::ResetResearch { player: 0 },
        ),
        (
            Button::ResetResources,
            SandboxCommand::ResetResources { player: 0 },
        ),
    ] {
        let id = button_id(button);
        assert_eq!(click_in_cheats(&mut ui, &view, id), [command]);
    }
}

#[test]
fn the_cheats_give_a_player_upgrades_one_level_at_a_time() {
    let (mut ui, mut view) = on_setup();
    let zergling_speed = Research::Upgrade(27);
    view.players[1].race = Some(SpawnRace::Terran);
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
    click_in_cheats(&mut ui, &view, side_id("cheats", Side::Enemies));
    assert_eq!(
        ui.research_race(),
        Some(SpawnRace::Terran),
        "the player's own"
    );
    let zerg = tab_id("research", Tab::Race(SpawnRace::Zerg));
    click_in_cheats(&mut ui, &view, zerg);
    assert_eq!(ui.research_race(), Some(SpawnRace::Zerg));
    let tile = Id::new(("sb_sandbox_research", zergling_speed));
    let set = |level| SandboxCommand::SetResearch {
        player: 1,
        research: zergling_speed,
        level,
    };
    assert_eq!(click_in_cheats(&mut ui, &view, tile), [set(1)]);
    // At its most, a click takes it back.
    view.players[1].research.levels[27] = 1;
    assert_eq!(click_in_cheats(&mut ui, &view, tile), [set(0)]);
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

/// What clicking `control` of the strip asks for with `selection` selected.
fn click_in_strip(
    ui: &mut SandboxUi,
    selection: SelectionView,
    size: Vec2,
    id: Id,
) -> Vec<SandboxCommand> {
    let mut view = crowded();
    view.selection = Some(selection);
    ui.set_palette_out(true);
    click(&view, ui, size, |ctx| widget(ctx, id))
}

#[test]
fn a_selection_of_any_players_can_be_removed() {
    for size in [vec2(1024.0, 640.0), vec2(1920.0, 1080.0)] {
        for owner in [0, 1, NEUTRAL_PLAYER] {
            let mut ui = SandboxUi::default();
            let id = strip_id(StripControl::Remove);
            let commands = click_in_strip(&mut ui, selected(owner), size, id);
            assert_eq!(commands, [SandboxCommand::RemoveSelection]);
        }
    }
}

#[test]
fn a_copy_puts_the_same_units_of_the_same_player_in_hand() {
    let copy = strip_id(StripControl::Copy);
    let mut selection = selected(3);
    selection.kinds = vec![(37, 7)];
    let mut ui = SandboxUi::default();
    assert_eq!(click_in_strip(&mut ui, selection, SCREEN, copy), []);
    assert_eq!(ui.hand, Some(Hand::Unit(37)));
    assert_eq!(ui.palette.count(), 7);
    assert_eq!(ui.palette.owner(&crowded()), 3);
}

#[test]
fn units_of_several_kinds_are_placed_together() {
    let at = pos2(700.0, 300.0);
    let (ctx, mut ui, mut view) = placing_at(at);
    let mut hydralisk = view.units[0].clone();
    hydralisk.unit_id = 38;
    view.units.push(hydralisk);
    ui.hold(Hand::Copies(vec![(37, 2), (38, 1)]));
    let events = vec![button(at, PointerButton::Primary, true)];
    let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
    let kinds: Vec<(u16, u8)> = out
        .commands
        .iter()
        .filter_map(|command| match command {
            SandboxCommand::Spawn { unit_id, count, .. } => Some((*unit_id, *count)),
            _ => None,
        })
        .collect();
    assert_eq!(kinds, [(37, 1), (37, 1), (38, 1)]);
}

#[test]
fn units_are_given_to_anyone_but_their_owner_and_minerals_to_nobody() {
    let give = |owner, to: Id| {
        let mut ui = SandboxUi::default();
        let open = strip_id(StripControl::Give);
        click_in_strip(&mut ui, selected(owner), SCREEN, open);
        let mut view = crowded();
        view.selection = Some(selected(owner));
        let ctx = context();
        for _ in 0..3 {
            frame(&ctx, &mut ui, &view, SCREEN);
        }
        let there = ctx.read_response(to).is_some();
        there.then(|| click(&view, &mut ui, SCREEN, |ctx| widget(ctx, to)))
    };
    let you = strip_id(StripControl::GiveToYou);
    let neutral = strip_id(StripControl::GiveToNeutral);
    let enemy = |id| square_id(GIVE_SQUARES, Some(id));
    let asked = |to| Some(vec![SandboxCommand::GiveSelection { to }]);
    assert_eq!(give(1, you), asked(0));
    assert_eq!(give(1, neutral), asked(NEUTRAL_PLAYER));
    assert_eq!(give(1, enemy(7)), asked(7));
    assert_eq!(give(1, enemy(1)), None);
    assert_eq!(give(0, you), None);
    assert_eq!(give(NEUTRAL_PLAYER, neutral), None);

    let mut view = crowded();
    let mut minerals = selected(NEUTRAL_PLAYER);
    minerals.max_hit_points = 0;
    minerals.resources = Some(1500);
    view.selection = Some(minerals);
    let mut ui = SandboxUi::default();
    ui.set_palette_out(true);
    let ctx = context();
    for _ in 0..2 {
        frame(&ctx, &mut ui, &view, SCREEN);
    }
    let drawn = |control| ctx.read_response(strip_id(control)).is_some();
    assert!(drawn(StripControl::Resources));
    assert!(!drawn(StripControl::Give) && !drawn(StripControl::Health));
}

#[test]
fn a_press_on_a_selected_units_upgrade_asks_for_one_more_level_and_for_none_from_the_most() {
    let press = |level, most, size| {
        let mut ui = SandboxUi::default();
        let mut zealot = selected(1);
        zealot.upgrades = vec![unit_upgrade(5, 0, 3), unit_upgrade(13, level, most)];
        let open = strip_id(StripControl::Upgrades);
        assert_eq!(click_in_strip(&mut ui, zealot.clone(), size, open), []);
        assert_eq!(ui.menu, Some(Menu::Upgrades));
        let mut view = crowded();
        view.selection = Some(zealot);
        let tile = unit_upgrade_id(13);
        let asked = click(&view, &mut ui, size, |ctx| widget(ctx, tile));
        assert_eq!(ui.menu, Some(Menu::Upgrades));
        asked
    };
    for size in [vec2(1024.0, 640.0), SCREEN] {
        for (level, most, next) in [(0, 3, 1), (2, 3, 3), (3, 3, 0), (0, 1, 1), (1, 1, 0)] {
            let asked = SandboxCommand::SetSelectionUpgrade {
                upgrade: 13,
                level: next,
            };
            assert_eq!(press(level, most, size), [asked]);
        }
    }
}

#[test]
fn the_upgrades_close_once_what_is_selected_has_none() {
    let ctx = context();
    let mut ui = SandboxUi::default();
    let mut view = crowded();
    let mut zealot = selected(1);
    zealot.upgrades = vec![unit_upgrade(13, 0, 3)];
    view.selection = Some(zealot);
    ui.set_palette_out(true);
    ui.open_unit_upgrades();
    for _ in 0..2 {
        frame(&ctx, &mut ui, &view, SCREEN);
    }
    assert_eq!(ui.menu, Some(Menu::Upgrades));
    view.selection = Some(selected(1));
    frame(&ctx, &mut ui, &view, SCREEN);
    assert_eq!(ui.menu, None);
}

#[test]
fn a_press_on_a_slider_sets_what_it_is_pressed_at() {
    let press = |control| {
        let mut ui = SandboxUi::default();
        let mut templar = selected(1);
        templar.shields = Some((40, 40));
        templar.energy = Some((50, 200));
        click_in_strip(&mut ui, templar, SCREEN, strip_id(control))
    };
    for (control, asked) in [
        (
            StripControl::Shields,
            SandboxCommand::SetSelectionShields(50),
        ),
        (StripControl::Health, SandboxCommand::SetSelectionHealth(50)),
        (StripControl::Energy, SandboxCommand::SetSelectionEnergy(50)),
    ] {
        assert_eq!(press(control), [asked]);
    }
}

/// The units the remover is tried on: a Hatchery with a Drone before it, and a mineral field.
const REMOVABLE: [MapUnitView; 3] = [
    MapUnitView {
        id: 10,
        area: [300, 100, 428, 196],
        is_resource: false,
    },
    MapUnitView {
        id: 11,
        area: [340, 180, 363, 203],
        is_resource: false,
    },
    MapUnitView {
        id: 12,
        area: [500, 100, 564, 132],
        is_resource: true,
    },
];

/// What pressing at the map pixel `from`, moving to `to` and letting go there removes.
fn removed(from: (i32, i32), to: (i32, i32)) -> Vec<u32> {
    let ctx = context();
    let (mut ui, mut view) = on_setup();
    view.units_on_map = REMOVABLE.to_vec();
    ui.take_remover();
    assert!(ui.is_removing());
    let screen = Rect::from_min_size(pos2(0.0, 0.0), SCREEN);
    let [from, to] = [from, to].map(|at| view.map_window.to_screen(screen, at));
    let mut commands = Vec::new();
    for events in [
        vec![Event::PointerMoved(from)],
        vec![Event::PointerMoved(from)],
        vec![button(from, PointerButton::Primary, true)],
        vec![Event::PointerMoved(to)],
        vec![button(to, PointerButton::Primary, false)],
    ] {
        commands.extend(frame_with(&ctx, &mut ui, &view, SCREEN, events).commands);
    }
    assert!(ui.is_removing(), "it stays in hand");
    commands
        .iter()
        .map(|command| match command {
            SandboxCommand::Remove(id) => *id,
            other => panic!("{other:?}"),
        })
        .collect()
}

#[test]
fn a_click_removes_the_smallest_unit_under_it_and_a_box_everything_it_touches() {
    assert_eq!(removed((350, 190), (350, 190)), [11]);
    assert_eq!(removed((310, 110), (310, 110)), [10]);
    assert_eq!(removed((510, 110), (510, 110)), [12]);
    assert!(removed((700, 110), (700, 110)).is_empty());
    assert_eq!(removed((290, 90), (600, 300)), [10, 11]);
    assert_eq!(removed((600, 300), (420, 90)), [10]);
    assert_eq!(removed((450, 90), (600, 300)), [12], "nothing but minerals");
}

#[test]
fn the_remover_is_a_chip_of_the_bar_and_a_right_press_lets_go_of_it() {
    let (mut ui, view) = on_setup();
    let press = |ui: &mut SandboxUi| {
        click(&view, ui, SCREEN, |ctx| widget(ctx, chip_id(Icon::Delete)));
        ui.is_removing()
    };
    assert!(press(&mut ui));
    assert!(!press(&mut ui));
    assert!(press(&mut ui));
    let ctx = context();
    let at = pos2(700.0, 300.0);
    for events in [
        vec![Event::PointerMoved(at)],
        vec![button(at, PointerButton::Primary, true)],
        vec![button(at, PointerButton::Secondary, true)],
        vec![button(at, PointerButton::Primary, false)],
    ] {
        let out = frame_with(&ctx, &mut ui, &view, SCREEN, events);
        assert_eq!(out.commands, []);
    }
    assert!(!ui.is_removing());
}

#[test]
fn mining_is_a_chip_of_the_bar_that_shows_what_workers_bring_in_and_puts_it_away() {
    let (_, mut view) = demo();
    assert_eq!(
        click_chip(&view, Icon::Mining),
        Some(vec![SandboxCommand::ShowMining(true)])
    );
    view.mining = Some(MiningView::default());
    assert_eq!(
        click_chip(&view, Icon::Mining),
        Some(vec![SandboxCommand::ShowMining(false)])
    );
}

/// Everything written on the screen in the second frame of the controls showing `view`.
fn written(view: &SandboxView) -> Vec<(String, Rect)> {
    let ctx = context();
    let mut ui = SandboxUi::default();
    frame(&ctx, &mut ui, view, SCREEN);
    ctx.begin_pass(RawInput {
        screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), SCREEN)),
        ..Default::default()
    });
    ui.frame(&ctx, view, None);
    let mut pass = ctx.end_pass();
    pass.textures_delta.clear();
    pass.shapes
        .into_iter()
        .filter_map(|shape| match shape.shape {
            Shape::Text(text) => Some((text.galley.text().into(), text.visual_bounding_rect())),
            _ => None,
        })
        .collect()
}

#[test]
fn what_is_mined_is_written_on_its_field_and_over_its_town_hall() {
    let (_, mut view) = demo();
    let field = [400, 100, 464, 132];
    let hall = [200, 100, 328, 196];
    view.mining = Some(MiningView {
        fields: vec![FieldView {
            area: field,
            rate: FieldRate::MineralsMined {
                per_minute: 657,
                best: None,
            },
            with_return: None,
        }],
        bases: vec![BaseView {
            area: hall,
            minerals: Some(BaseMinerals::Mined(5930)),
            gas: None,
        }],
        ..MiningView::default()
    });
    let on_screen = |[left, top, right, bottom]: [i32; 4]| {
        let screen = Rect::from_min_size(pos2(0.0, 0.0), SCREEN);
        Rect::from_min_max(
            view.map_window.to_screen(screen, (left, top)),
            view.map_window.to_screen(screen, (right, bottom)),
        )
    };
    let texts = written(&view);
    let at = |text: &str| texts.iter().find(|x| x.0 == text).map(|x| x.1);
    assert!(on_screen(field).contains_rect(at("657").unwrap()));
    let total = at("5930").unwrap();
    let hall = on_screen(hall);
    assert!(total.bottom() < hall.top(), "{total:?} over {hall:?}");
    assert!(hall.x_range().contains(total.center().x));

    view.mining = None;
    assert!(written(&view).iter().all(|x| x.0 != "657"));
}

/// What is written over the map for `fields`, `bases` and `best_spots`, in reading order.
fn written_of_mining(mining: MiningView) -> Vec<String> {
    let (_, mut view) = demo();
    view.mining = Some(MiningView::default());
    let without: Vec<_> = written(&view).into_iter().map(|x| x.0).collect();
    view.mining = Some(mining);
    let mut texts: Vec<_> = written(&view).into_iter().map(|x| x.0).collect();
    for text in without {
        let at = texts.iter().position(|x| *x == text).unwrap();
        texts.remove(at);
    }
    texts
}

#[test]
fn a_field_says_what_it_gives_or_would() {
    let ahead = |straight, best| FieldRate::Minerals(Ahead { straight, best });
    let mined = |per_minute, best| FieldRate::MineralsMined { per_minute, best };
    for (rate, says) in [
        (FieldRate::Pending, &["\u{2026}"][..]),
        (ahead(65, None), &["65"]),
        (ahead(57, Some(65)), &["57\u{2013}65"]),
        (mined(93, None), &["93"]),
        (mined(57, Some(65)), &["57", "/ 65"]),
        (mined(64, Some(65)), &["64"]),
        (mined(65, Some(65)), &["65"]),
        (
            FieldRate::Gas {
                three: 306,
                four: None,
            },
            &["3 workers", "306"],
        ),
        (
            FieldRate::Gas {
                three: 246,
                four: Some(306),
            },
            &["3 workers", "246", "4 workers", "306"],
        ),
        (FieldRate::GasMined(302), &["302"]),
    ] {
        let texts = written_of_mining(MiningView {
            fields: vec![FieldView {
                area: [400, 100, 464, 132],
                rate,
                with_return: None,
            }],
            ..MiningView::default()
        });
        assert_eq!(texts, says, "{rate:?}");
    }
}

#[test]
fn a_field_names_the_key_of_return_cargo_where_it_gains() {
    let ahead = |straight, best| FieldRate::Minerals(Ahead { straight, best });
    let mined = |per_minute, best| FieldRate::MineralsMined { per_minute, best };
    for (rate, says) in [
        (ahead(57, Some(65)), &["57\u{2013}65", "Q", "74"][..]),
        (ahead(65, None), &["65", "Q", "74"]),
        (mined(57, Some(65)), &["57", "/ 65", "Q", "74"]),
        (mined(65, Some(65)), &["65", "Q", "74"]),
    ] {
        let texts = written_of_mining(MiningView {
            fields: vec![FieldView {
                area: [400, 100, 464, 132],
                rate,
                with_return: Some(74),
            }],
            return_key: "Q".into(),
            ..MiningView::default()
        });
        assert_eq!(texts, says, "{rate:?}");
    }
}

#[test]
fn when_to_press_return_cargo_is_written_beside_where_on_the_side_away_from_the_other_walk() {
    let (_, mut view) = demo();
    let screen = Rect::from_min_size(pos2(0.0, 0.0), SCREEN);
    for other_is_below in [true, false] {
        let row = |y: i32| -> Vec<(i32, i32)> { (0..100).map(|x| (600 - x, y)).collect() };
        view.mining = Some(MiningView {
            timed_return: Some(TimedReturnView {
                walk: row(200),
                walk_alone: row(if other_is_below { 220 } else { 180 }),
                press_at: row(200)[..10].to_vec(),
                press_after: (0.0, 0.42),
            }),
            return_key: "Q".into(),
            ..MiningView::default()
        });
        let texts = written(&view);
        let at = |text: &str| texts.iter().find(|x| x.0 == text).map(|x| x.1);
        let label = at("Q").unwrap().union(at("0\u{2013}0.4 s").unwrap());
        let press = view.map_window.to_screen(screen, (600, 200));
        match other_is_below {
            true => assert!(label.bottom() < press.y && label.bottom() > press.y - 30.0),
            false => assert!(label.top() > press.y && label.top() < press.y + 30.0),
        }
    }
}

#[test]
fn a_base_says_what_it_gets_or_would() {
    let ahead = |straight, best| {
        Some(BaseMinerals::Ahead {
            workers: 9,
            rate: Ahead { straight, best },
        })
    };
    for (minerals, gas, says) in [
        (
            ahead(595, Some(602)),
            None,
            &["9 workers", "595\u{2013}602", "per min"][..],
        ),
        (ahead(602, None), None, &["9 workers", "602", "per min"]),
        (
            ahead(602, None),
            Some(306),
            &["9 workers", "602", "306", "per min"],
        ),
        (Some(BaseMinerals::Mined(593)), None, &["593", "per min"]),
        (None, Some(306), &["306", "per min"]),
    ] {
        let texts = written_of_mining(MiningView {
            bases: vec![BaseView {
                area: [200, 100, 328, 196],
                minerals,
                gas,
            }],
            ..MiningView::default()
        });
        assert_eq!(texts, says);
    }
}

#[test]
fn what_the_best_spots_give_is_written_left_of_the_biggest_patch_of_them() {
    let (_, mut view) = demo();
    let row = (0..10).map(|x| (400 + x * SPOT_SIZE, 200));
    view.mining = Some(MiningView {
        best_spots: Some(BestSpotsView {
            spots: row.chain([(300, 100), (300, 108)]).collect(),
            per_minute: 657,
        }),
        ..MiningView::default()
    });
    let texts = written(&view);
    let rate = texts.iter().find(|x| x.0 == "657").unwrap().1;
    let screen = Rect::from_min_size(pos2(0.0, 0.0), SCREEN);
    let row = view
        .map_window
        .to_screen(screen, (400 - SPOT_SIZE / 2, 200));
    assert!(rate.right() < row.x && rate.right() > row.x - 30.0);
    assert!((rate.center().y - row.y).abs() < 4.0, "{rate:?} at {row:?}");
}

#[test]
fn a_building_for_gas_is_named_on_the_side_away_from_the_geyser() {
    let (_, mut view) = demo();
    view.units[0].footprint = (96, 64);
    let name = view.units[0].name.clone();
    let screen = Rect::from_min_size(pos2(0.0, 0.0), SCREEN);
    for geyser_below in [true, false] {
        view.mining = Some(MiningView {
            gas_spot: Some(GasSpotView {
                unit_id: view.units[0].unit_id,
                position: (432, 192),
                geyser: (528, if geyser_below { 224 } else { 160 }),
                per_minute: 657,
            }),
            ..MiningView::default()
        });
        let texts = written(&view);
        let rate = texts.iter().find(|x| x.0 == "657").unwrap().1;
        // The palette may say it too.
        let mut named = texts.iter().filter(|x| x.0 == name).map(|x| x.1);
        let named = named
            .find(|x| x.y_range().contains(rate.center().y))
            .unwrap();
        let label = named.union(rate);
        let top = view.map_window.to_screen(screen, (432, 160));
        let bottom = view.map_window.to_screen(screen, (432, 224));
        assert!(named.right() < rate.left());
        assert!(label.x_range().contains(top.x), "{label:?} at {top:?}");
        match geyser_below {
            true => assert!(label.bottom() < top.y && label.bottom() > top.y - 20.0),
            false => assert!(label.top() > bottom.y && label.top() < bottom.y + 20.0),
        }
    }
}

/// The controls of a demo whose bases are measured as `measure` says.
fn measuring(measure: MeasureView) -> SandboxView {
    let (_, mut view) = demo();
    view.mining = Some(MiningView {
        measure: Some(measure),
        ..MiningView::default()
    });
    view
}

const MEASURING: MeasureView = MeasureView::Running {
    finished_bases: 2,
    total_bases: 13,
};

#[test]
fn measuring_is_started_and_stopped_from_the_bar_under_the_main_one() {
    let clicked = |measure| {
        let view = measuring(measure);
        click(&view, &mut SandboxUi::default(), SCREEN, |ctx| {
            widget(ctx, measure::button_id())
        })
    };
    let asked = clicked(MeasureView::Offered);
    let [SandboxCommand::MeasureMining { near }] = asked[..] else {
        panic!("{asked:?}");
    };
    // The middle of what is seen of the map.
    let view = measuring(MeasureView::Offered);
    let screen = Rect::from_min_size(pos2(0.0, 0.0), SCREEN);
    let near = view.map_window.to_screen(screen, near);
    assert!((near.x - screen.center().x).abs() < 2.0, "{near:?}");
    assert!(near.y < screen.center().y, "{near:?}");

    assert_eq!(clicked(MEASURING), [SandboxCommand::StopMeasuring]);
    let texts = written(&measuring(MEASURING));
    assert!(texts.iter().any(|x| x.0 == "2 of 13 bases"));
}

#[test]
fn the_measure_bar_ends_where_the_main_one_does_and_stands_clear_of_the_rest() {
    for pixels in [
        vec2(1024.0, 640.0),
        vec2(1280.0, 720.0),
        vec2(1920.0, 1080.0),
    ] {
        for (measure, has_panels) in [
            (MeasureView::Offered, false),
            (MEASURING, false),
            (MeasureView::Offered, true),
            (MEASURING, true),
        ] {
            let size = pixels / pixels_per_point(pixels.x, pixels.y, 100);
            let mut view = measuring(measure);
            view.map_changed = true;
            let mut ui = SandboxUi::default();
            ui.set_palette_out(has_panels);
            ui.show_cheats(has_panels);
            let ctx = context();
            frame(&ctx, &mut ui, &view, size);
            let rects = frame(&ctx, &mut ui, &view, size).hit_rects;
            let bar = area(&ctx, "sb_sandbox_measure").unwrap();
            assert!(rects.contains(&bar), "it takes the pointer");
            for other in rects.iter().filter(|&&rect| rect != bar) {
                assert!(
                    !other.intersects(bar),
                    "{measure:?} at {bar:?} runs into {other:?} at {pixels:?}"
                );
            }
            if !has_panels {
                let main = area(&ctx, "sb_sandbox_bar").unwrap();
                assert!((bar.right() - main.right()).abs() < 1.0, "{bar:?} {main:?}");
            }
        }
    }
}

#[test]
fn a_changed_map_file_is_reloaded_from_the_bar_under_the_main_one() {
    let (mut ui, mut view) = demo();
    let ctx = context();
    frame(&ctx, &mut ui, &view, SCREEN);
    assert!(ctx.read_response(map_changed::reload_id()).is_none());

    view.map_changed = true;
    let asked = click(&view, &mut ui, SCREEN, |ctx| {
        widget(ctx, map_changed::reload_id())
    });
    assert_eq!(asked, [SandboxCommand::ReloadMap]);
}

/// The notice up after a frame at `time`, with the game's window in front or not.
fn notice_at(
    ctx: &Context,
    ui: &mut SandboxUi,
    view: &SandboxView,
    time: f64,
    in_front: bool,
) -> Option<Notice> {
    let view = SandboxView {
        in_front,
        ..view.clone()
    };
    ctx.begin_pass(RawInput {
        screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), SCREEN)),
        time: Some(time),
        ..Default::default()
    });
    ui.frame(ctx, &view, None);
    let mut pass = ctx.end_pass();
    let _ = ctx.tessellate(pass.shapes, ctx.pixels_per_point());
    pass.textures_delta.clear();
    ui.toast.as_ref().map(|x| x.notice)
}

fn save(number: u32, updated: bool) -> Option<MapSave> {
    Some(MapSave { number, updated })
}

#[test]
fn what_a_save_did_stays_up_until_the_player_had_time_to_read_it() {
    let (mut ui, mut view) = demo();
    let ctx = context();
    let mut at =
        |view: &SandboxView, time, in_front| notice_at(&ctx, &mut ui, view, time, in_front);
    assert_eq!(at(&view, 0.0, true), None);
    view.map_save = save(1, true);
    assert_eq!(at(&view, 1.0, false), Some(Notice::MapUpdated));
    assert_eq!(at(&view, 100.0, false), Some(Notice::MapUpdated));
    // A look too short to read it doesn't count.
    assert_eq!(at(&view, 101.0, true), Some(Notice::MapUpdated));
    assert_eq!(at(&view, 102.0, false), Some(Notice::MapUpdated));
    assert_eq!(at(&view, 200.0, true), Some(Notice::MapUpdated));
    let read = 200.0 + TOAST_SECS;
    assert_eq!(at(&view, read - 0.1, true), Some(Notice::MapUpdated));
    // It fades, and is gone a moment later for good.
    at(&view, read + 0.01, true);
    assert_eq!(at(&view, read + 1.0, true), None);
    assert_eq!(at(&view, read + 2.0, false), None);
    // The next save is told of even if it did the same.
    view.map_save = save(2, true);
    assert_eq!(at(&view, read + 3.0, true), Some(Notice::MapUpdated));
}

#[test]
fn a_save_with_nothing_new_doesnt_hide_that_the_game_changed() {
    let (mut ui, mut view) = demo();
    let ctx = context();
    let mut after = |map_save, time| {
        view.map_save = map_save;
        notice_at(&ctx, &mut ui, &view, time, false)
    };
    assert_eq!(after(save(1, false), 1.0), Some(Notice::NothingToUpdate));
    assert_eq!(after(save(2, true), 2.0), Some(Notice::MapUpdated));
    assert_eq!(after(save(3, false), 3.0), Some(Notice::MapUpdated));
    // The game has to start again on the next one, which the bar in the notice's place says.
    assert_eq!(after(None, 4.0), None);
    assert_eq!(after(save(4, false), 5.0), Some(Notice::NothingToUpdate));
}

#[test]
fn the_bar_of_a_changed_map_file_stands_clear_of_the_panels() {
    for pixels in [
        vec2(1024.0, 640.0),
        vec2(1280.0, 720.0),
        vec2(1920.0, 1080.0),
    ] {
        let size = pixels / pixels_per_point(pixels.x, pixels.y, 100);
        let (mut ui, mut view) = busiest();
        view.map_changed = true;
        ui.set_palette_out(true);
        ui.show_cheats(true);
        let ctx = context();
        frame(&ctx, &mut ui, &view, size);
        let rects = frame(&ctx, &mut ui, &view, size).hit_rects;
        let changed = ctx
            .memory(|memory| memory.area_rect(Id::new("sb_sandbox_map_changed")))
            .unwrap();
        assert!(rects.contains(&changed), "it takes the pointer");
        for other in rects.iter().filter(|&&rect| rect != changed) {
            assert!(
                !other.intersects(changed),
                "{changed:?} runs into {other:?} at {pixels:?}"
            );
        }
    }
}
