use egui::{Context, Id, RawInput, Rect, pos2, vec2};

use super::*;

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
    let out = ui.frame(ctx, view, 17, false);
    let mut pass = ctx.end_pass();
    let _ = ctx.tessellate(pass.shapes, ctx.pixels_per_point());
    pass.textures_delta.clear();
    out
}

/// The busiest the bar gets: paused, placing a unit with a long name, every cheat on.
fn busiest() -> (SandboxUi, SandboxView) {
    let view = SandboxView {
        paused: true,
        speed: 4,
        can_change_speed: true,
        saved_seconds: Some(17),
        cheats: Cheat::ALL.iter().map(|&cheat| (cheat, true)).collect(),
        can_add_resources: true,
        can_spawn: true,
        can_remove: true,
        local_race: Some(SpawnRace::Terran),
        units: vec![SpawnUnitView {
            unit_id: 9,
            name: "Science Vessel".into(),
            icon: None,
        }],
        ..SandboxView::default()
    };
    let ui = SandboxUi {
        armed: Some(Armed::Place),
        form: SpawnForm {
            unit: Some(9),
            count: 2,
            ..SpawnForm::default()
        },
        ..SandboxUi::default()
    };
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
    let size = vec2(1920.0, 1080.0);
    assert!(!BarLayout::for_screen(Rect::from_min_size(pos2(0.0, 0.0), size)).compact);
    let (bar, band_end) = bar_and_band(size);
    assert_eq!(bar.left(), BAND_START + 8.0);
    assert!(bar.right() < band_end, "{bar:?} runs past {band_end}");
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

#[test]
fn escape_lets_go_of_what_is_armed_before_the_panel() {
    let mut ui = SandboxUi {
        armed: Some(Armed::Place),
        open: Some(DropPanel::Spawn),
        ..SandboxUi::default()
    };
    assert!(ui.escape());
    assert_eq!(ui.armed, None);
    assert_eq!(ui.open, Some(DropPanel::Spawn));
    assert!(ui.escape());
    assert_eq!(ui.open, None);
    assert!(!ui.escape());
}

#[test]
fn hiding_lets_go_of_everything_and_draws_only_the_reminder() {
    let ctx = context();
    let (mut ui, view) = busiest();
    ui.open = Some(DropPanel::Cheats);
    ui.toggle_hidden();
    assert_eq!(ui.armed, None);
    assert_eq!(ui.open, None);
    let out = frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    assert_eq!(out.hit_rects.len(), 1);
    assert!(out.commands.is_empty());
}

#[test]
fn keys_between_frames_go_out_with_the_next_frame() {
    let ctx = context();
    let (mut ui, mut view) = busiest();
    ui.armed = None;
    view.paused = false;
    frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    ui.toggle_paused();
    assert!(ui.remove_selection());
    let out = frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    assert_eq!(
        out.commands,
        [
            SandboxCommand::SetPaused(true),
            SandboxCommand::RemoveSelection
        ]
    );
    assert!(
        frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0))
            .commands
            .is_empty()
    );
}

#[test]
fn a_load_or_reset_offers_its_undo_and_a_save_does_not() {
    let (mut ui, view) = busiest();
    ui.remember(&view, 95);
    ui.issue(SandboxCommand::Save);
    let toast = ui.toast.clone().unwrap();
    assert_eq!(toast.text, "Saved at 01:35");
    assert!(!toast.undo);
    ui.issue(SandboxCommand::Load);
    let toast = ui.toast.clone().unwrap();
    assert_eq!(toast.text, "Loaded 00:17");
    assert!(toast.undo);
    ui.issue(SandboxCommand::Reset);
    assert!(ui.toast.as_ref().unwrap().undo);
}

#[test]
fn an_armed_placement_ends_with_the_power_it_needs() {
    let (mut ui, mut view) = busiest();
    view.can_spawn = false;
    ui.remember(&view, 0);
    assert_eq!(ui.armed, None);
}

#[test]
fn game_time_is_written_in_two_digit_fields() {
    assert_eq!(time_text(17), "00:17");
    assert_eq!(time_text(754), "12:34");
    assert_eq!(time_text(3930), "1:05:30");
}

#[test]
fn resource_amounts_are_grouped_by_thousands() {
    assert_eq!(thousands(1_000), "1,000");
    assert_eq!(thousands(10_000), "10,000");
    assert_eq!(thousands(999), "999");
}

#[test]
fn every_spawnable_unit_is_listed_once() {
    let mut ids: Vec<u16> = spawn_units(|_| (String::new(), None))
        .iter()
        .map(|unit| unit.unit_id)
        .collect();
    let count = ids.len();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), count);
    for race in SpawnRace::ALL {
        for buildings in [false, true] {
            assert!(roster(race, buildings).len() <= TILE_COLUMNS * 3);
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
        (format!("{race} Unit {id}"), None)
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
            simplified: vec![(SimplifiedState::Burrowed, 2), (SimplifiedState::Loaded, 1)],
        }),
    };
    assert_eq!(
        scenario_saved_text(&save),
        "Saved “Mutas”\n3 units were saved without their state: 2 burrowed, 1 loaded."
    );
    let one = ScenarioSaveView {
        seq: 3,
        result: Ok(ScenarioSaved {
            name: "Mutas".into(),
            simplified: vec![(SimplifiedState::Egg, 1)],
        }),
    };
    assert_eq!(
        scenario_saved_text(&one),
        "Saved “Mutas”\n1 unit was saved without its state: 1 egg."
    );
    let failed = ScenarioSaveView {
        seq: 4,
        result: Err(()),
    };
    assert_eq!(scenario_saved_text(&failed), "Couldn't save the scenario");
}
