use egui::{Color32, Context, Id, RawInput, Rect, pos2, vec2};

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
        result: Err(()),
    };
    assert_eq!(scenario_saved_text(&failed), "Couldn't save the scenario");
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

#[test]
fn keeping_the_position_says_edit_starts_from_it() {
    let (mut ui, view) = busiest();
    ui.remember(&view);
    ui.issue(SandboxCommand::KeepPosition);
    assert_eq!(
        ui.toast.as_ref().map(|x| x.text.as_str()),
        Some("Position kept. Edit now starts from here.")
    );
}

fn play_goal(kind: GoalKind, label: &str, value: u32, target: u32) -> PlayGoalView {
    PlayGoalView {
        kind,
        label: Some(label.into()),
        value,
        target,
        state: GoalState::Pending,
    }
}

/// A scenario as played: a long name, three goals, and a result with a full history.
fn play_view(phase: PlayPhase) -> SandboxView {
    let goals = vec![
        play_goal(GoalKind::Kill, "Marines", 3, 8),
        play_goal(GoalKind::LoseMoreThan, "Mutalisks", 1, 2),
        play_goal(GoalKind::Survive, "Time", 75, 120),
    ];
    let attempt = |attempt| AttemptResultView {
        attempt,
        passed: attempt % 2 == 0,
        seconds: 31.0,
        goals: goals.clone(),
    };
    let (mut view, _) = (busiest().1, ());
    view.scenario.name = Some("Muta micro vs marines at the natural".into());
    view.play = Some(ScenarioPlayView {
        name: "Muta micro vs marines at the natural".into(),
        phase,
        attempt: 12,
        goals: goals.clone(),
        coach: Some(CoachView {
            mark: CoachMark::Attack {
                at: pos2(900.0, 400.0),
                radius: 20.0,
            },
            caption: Some("Attack the marine at the edge".into()),
            moment: 1,
        }),
        result: (phase == PlayPhase::Ended).then(|| attempt(12)),
        history: (8..=12).map(attempt).collect(),
        unavailable: None,
        from_builder: false,
    });
    view
}

fn play_rects(phase: PlayPhase, size: Vec2) -> (SandboxFrame, Option<Rect>, Option<Rect>) {
    let ctx = context();
    let mut ui = SandboxUi::default();
    let view = play_view(phase);
    frame(&ctx, &mut ui, &view, size);
    let out = frame(&ctx, &mut ui, &view, size);
    let hud = ctx.memory(|memory| memory.area_rect(Id::new("sb_scenario_hud")));
    let panel = ctx.memory(|memory| {
        memory
            .area_rect(Id::new("sb_scenario_card"))
            .or_else(|| memory.area_rect(Id::new("sb_scenario_result")))
    });
    (out, hud, panel)
}

#[test]
fn the_scenario_hud_fits_the_bars_band_at_1080p_and_720p() {
    for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
        let (_, hud, _) = play_rects(PlayPhase::Running, size);
        let hud = hud.unwrap();
        let band_end = size.x - RESOURCES_WIDTH * size.y / 1080.0;
        assert!(hud.right() <= band_end, "{size:?}: {hud:?} past {band_end}");
        assert!(hud.left() >= BAND_START * size.y / 1080.0);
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
    for phase in [PlayPhase::Card, PlayPhase::Running, PlayPhase::Ended] {
        let ctx = context();
        let mut ui = SandboxUi::default();
        let mut view = play_view(phase);
        let play = view.play.as_mut().unwrap();
        play.goals = kinds
            .iter()
            .map(|&kind| play_goal(kind, "Marines", 1, 4))
            .collect();
        if let Some(result) = play.result.as_mut() {
            result.goals = play.goals.clone();
        }
        let size = vec2(1920.0, 1080.0);
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
    }
}

#[test]
fn a_played_scenario_draws_none_of_the_builders_controls() {
    let ctx = context();
    let mut ui = SandboxUi::default();
    let view = play_view(PlayPhase::Running);
    frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    frame(&ctx, &mut ui, &view, vec2(1920.0, 1080.0));
    assert!(
        ctx.memory(|memory| memory.area_rect(Id::new("sb_sandbox_bar")))
            .is_none()
    );
}

#[test]
fn the_start_card_and_the_result_stand_where_the_inspector_does_above_the_command_card() {
    for phase in [PlayPhase::Card, PlayPhase::Ended] {
        for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
            let (out, _, panel) = play_rects(phase, size);
            let panel = panel.unwrap();
            let screen = Rect::from_min_size(pos2(0.0, 0.0), size);
            let (origin, _) = inspector::place(screen);
            assert_eq!(panel.min, origin, "{phase:?}");
            assert_eq!(panel.width(), inspector::WIDTH, "{phase:?}");
            // The command card's top on both screens.
            let card_top = size.y * 733.0 / 1080.0;
            assert!(panel.bottom() < card_top, "{phase:?} {size:?}: {panel:?}");
            assert!(out.hit_rects.contains(&panel));
        }
    }
}

#[test]
fn the_restart_key_makes_a_new_attempt_only_once_the_scenario_has_started() {
    let ctx = context();
    let mut ui = SandboxUi::default();
    let card = play_view(PlayPhase::Card);
    frame(&ctx, &mut ui, &card, vec2(1920.0, 1080.0));
    assert!(!ui.retry_attempt());
    let running = play_view(PlayPhase::Running);
    frame(&ctx, &mut ui, &running, vec2(1920.0, 1080.0));
    assert!(ui.retry_attempt());
    let out = frame(&ctx, &mut ui, &running, vec2(1920.0, 1080.0));
    assert_eq!(out.commands, vec![SandboxCommand::RetryAttempt]);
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
fn try_waits_for_a_pass_goal_and_a_position_to_come_back_to() {
    let (_, mut view) = editing_with_draft(None);
    assert!(try_unavailable(&view).is_some(), "no scenario can be made");
    view.scenario_draft = Some(ScenarioDraftView::default());
    assert!(try_unavailable(&view).is_some(), "no goal yet");
    let mut losses_only = draft();
    losses_only.goals.retain(|x| !x.pass);
    view.scenario_draft = Some(losses_only);
    assert!(try_unavailable(&view).is_some(), "no attempt can pass");
    view.scenario_draft = Some(draft());
    assert_eq!(try_unavailable(&view), None);
    view.state_unavailable = Some(StateUnavailable::EudTriggers);
    assert!(try_unavailable(&view).is_some(), "no way back to Edit");
}

/// A scenario being played, from the builder (`from_builder`) or in a game started to play it.
fn playing(from_builder: bool) -> (SandboxUi, SandboxView) {
    let (ui, mut view) = editing_with_draft(Some(draft()));
    view.mode = match from_builder {
        true => Mode::Scenario,
        false => Mode::Play,
    };
    view.play = Some(ScenarioPlayView {
        name: "Ramp".into(),
        phase: PlayPhase::Running,
        attempt: 1,
        goals: Vec::new(),
        coach: None,
        result: None,
        history: Vec::new(),
        unavailable: None,
        from_builder,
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
fn a_scenario_played_in_the_builder_shows_its_way_back_under_the_hud() {
    for size in [vec2(1920.0, 1080.0), vec2(1280.0, 720.0)] {
        let ctx = context();
        let (mut ui, view) = playing(true);
        frame(&ctx, &mut ui, &view, size);
        frame(&ctx, &mut ui, &view, size);
        let area = |id: &str| ctx.memory(|memory| memory.area_rect(Id::new(id)));
        let hud = area("sb_scenario_hud").unwrap();
        let tag = area("sb_scenario_builder_tag").unwrap();
        assert!(tag.top() > hud.bottom(), "{size:?}: {tag:?} under {hud:?}");
        assert!(tag.right() < size.x * 0.75, "{size:?}: {tag:?}");
        let band_end = size.x - RESOURCES_WIDTH * size.y / 1080.0;
        assert!(hud.right() < band_end, "{size:?}: {hud:?}");
    }
}

#[test]
fn the_goals_tool_lets_go_of_a_goal_being_set_up_before_it_lets_go_of_itself() {
    let (mut ui, _) = editing_with_draft(Some(draft()));
    ui.set_tool(Tool::Goals, None);
    ui.authoring.goal_form = Some(authoring::GoalForm {
        kind: authoring::NewKind::Within,
        owner: None,
        unit_type: None,
        amount: 60,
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
        for tool in [Tool::Goals, Tool::Select] {
            let ctx = context();
            let (mut ui, view) = editing_with_draft(Some(draft()));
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
