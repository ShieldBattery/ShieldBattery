//! Simple rules: a computer player's side split into groups of its units, each given orders at
//! times of a run and reactions to what happens to it.
//!
//! The scenario's inspector lists a side's groups under Controlled by, the selection's makes a
//! group of the units selected, and with a group open the inspector edits it: its name, its units,
//! its reactions and its orders. Orders are given on the map, acting as the side, while its group
//! is open; the host keeps each one at the frame the orders strip's cursor is on rather than
//! carrying it out. The strip under the bar holds the group's orders along a timeline, the side's
//! other groups' faint, and the map shows where the order selected sends the group and where its
//! units retreat to.

use egui::{
    Area, Context, Id, LayerId, Order, Painter, Pos2, Rect, Sense, Shape, Stroke, StrokeKind, Ui,
    pos2, vec2,
};

use super::authoring::{MAX_SECONDS, icon_button};
use super::icons::Icon;
use super::inspector::{CHIP_ROW, chip_rows, choice_chip, note, section, text_field};
use super::map::console_top;
use super::reference::{BAR, DIAMOND, HEIGHT, MOMENT_REACH, paint_diamond, strip_panel};
use super::scenario_play::{clock_of_frames, paint_marks};
use super::{
    BarPlaces, DraftSideView, MarkView, MomentView, SandboxCommand, SandboxView, ScenarioDraftView,
    ScenarioEdit, SelectionView, hint, row,
};
use crate::colors::{BLUE10, BLUE60, BLUE80, BLUE99, GREY_BLUE80};
use crate::kit::text::{self, BodyWeight};
use crate::kit::{theme, widgets};
use crate::{tr, tr_plural};

/// A group of a side's simple rules: the side's player and the group's index among its groups.
pub type GroupAt = (u8, usize);

/// A group of a side following simple rules, its points on the screen as the map is on screen now.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct DraftGroupView {
    pub name: String,
    /// How many of its units are on the map.
    pub units: u32,
    /// Where its units stand in the middle of, while any are on the map.
    pub centre: Option<Pos2>,
    /// By frame.
    pub orders: Vec<DraftOrderView>,
    /// Whether its units fight back when attacked.
    pub fight_back: bool,
    /// Below what share of health, in percent, its units retreat, and where to.
    pub retreat: Option<(u8, Pos2)>,
    /// How far its units chase enemies, in tiles.
    pub chase: Option<u8>,
    /// Every how many frames its orders start over.
    pub repeat_every: Option<u32>,
}

/// One of a group's timed orders.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct DraftOrderView {
    pub frame: u32,
    pub kind: GroupOrderKind,
    /// Where it sends the group, or where the unit it attacks stands, if anywhere.
    pub target: Option<Pos2>,
}

/// A kind of a group's timed order.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum GroupOrderKind {
    Move,
    AttackMove,
    Patrol,
    Hold,
    Stop,
    AttackUnit,
    Gather,
}

/// A kind an order can be made from another of its set: a move, attack-move or patrol any other of
/// them, to the same point, and a hold a stop or a stop a hold.
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum OrderChoice {
    Move,
    AttackMove,
    Patrol,
    Hold,
    Stop,
}

/// The group open in the builder, and what goes with it.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Default)]
pub struct GroupEditingView {
    /// The group open: orders given to its side on the map are kept as its own.
    pub group: Option<GroupAt>,
    /// The frame of a run an order given to it is kept at.
    pub cursor: u32,
    /// Its order selected, by index.
    pub order: Option<usize>,
    /// How many of the units selected are in it.
    pub selected_in_group: u32,
}

impl GroupOrderKind {
    fn label(self) -> String {
        match self {
            GroupOrderKind::Move => tr!("sandbox.groupOrderMove", "Move"),
            GroupOrderKind::AttackMove => tr!("sandbox.groupOrderAttackMove", "Attack-move"),
            GroupOrderKind::Patrol => tr!("sandbox.groupOrderPatrol", "Patrol"),
            GroupOrderKind::Hold => tr!("sandbox.groupOrderHold", "Hold position"),
            GroupOrderKind::Stop => tr!("sandbox.groupOrderStop", "Stop"),
            GroupOrderKind::AttackUnit => tr!("sandbox.groupOrderAttackUnit", "Attack a unit"),
            GroupOrderKind::Gather => tr!("sandbox.groupOrderGather", "Gather"),
        }
    }

    /// The kinds an order of this kind can be made, itself among them; none for one whose kind is
    /// kept as it was given.
    fn choices(self) -> &'static [OrderChoice] {
        match self {
            GroupOrderKind::Move | GroupOrderKind::AttackMove | GroupOrderKind::Patrol => &[
                OrderChoice::Move,
                OrderChoice::AttackMove,
                OrderChoice::Patrol,
            ],
            GroupOrderKind::Hold | GroupOrderKind::Stop => &[OrderChoice::Hold, OrderChoice::Stop],
            GroupOrderKind::AttackUnit | GroupOrderKind::Gather => &[],
        }
    }
}

impl OrderChoice {
    fn kind(self) -> GroupOrderKind {
        match self {
            OrderChoice::Move => GroupOrderKind::Move,
            OrderChoice::AttackMove => GroupOrderKind::AttackMove,
            OrderChoice::Patrol => GroupOrderKind::Patrol,
            OrderChoice::Hold => GroupOrderKind::Hold,
            OrderChoice::Stop => GroupOrderKind::Stop,
        }
    }
}

/// The most groups a side's rules can have.
const MAX_GROUPS: usize = 16;
/// The longest a group's name can be, in characters typed.
const MAX_NAME: usize = 32;
/// The shares of health a retreat steps through, in percent, and the one it starts at.
const RETREAT_STEP: u8 = 5;
const RETREAT_MIN: u8 = 5;
const RETREAT_MAX: u8 = 95;
const DEFAULT_RETREAT: u8 = 30;
/// The range a chase starts at, and the most it can have, in tiles.
const DEFAULT_CHASE: u8 = 7;
const MAX_CHASE: u8 = 32;
/// How many frames make a second of game time, as orders are timed.
const FRAMES_PER_SECOND: u32 = 24;
/// How long the orders strip's timeline is at the least, in frames: a minute.
const MIN_TIMELINE: u32 = 60 * FRAMES_PER_SECOND;
/// How far the timeline runs past the last order, in frames.
const TIMELINE_PAST_LAST: u32 = 10 * FRAMES_PER_SECOND;
/// The radius of the ring the map marks an order's target with, in map pixels.
const TARGET_RADIUS: f32 = 24.0;

/// What simple rules keep of their own.
#[derive(Default)]
pub(super) struct GroupsUi {
    /// Whether the next click on the map sets the open group's retreat point.
    picking_retreat: bool,
    /// The group whose name is being typed, and what has been typed.
    renaming: Option<(GroupAt, String)>,
}

impl GroupsUi {
    /// Lets go of what a tool or mode change ends.
    pub(super) fn reset(&mut self) {
        self.picking_retreat = false;
        self.renaming = None;
    }

    /// Lets go of whatever `Esc` lets go of first: the retreat point being picked.
    pub(super) fn escape(&mut self) -> bool {
        std::mem::take(&mut self.picking_retreat)
    }

    /// Lets go of what belonged to a group no longer open.
    pub(super) fn remember(&mut self, view: &SandboxView) {
        let open = open_group(view).map(|x| x.0);
        if open.is_none() {
            self.picking_retreat = false;
        }
        if self.renaming.as_ref().is_some_and(|x| Some(x.0) != open) {
            self.renaming = None;
        }
    }

    #[cfg(test)]
    pub(super) fn pick_retreat_for_test(&mut self) {
        self.picking_retreat = true;
    }
}

fn edit(edit: ScenarioEdit) -> SandboxCommand {
    SandboxCommand::EditScenario(edit)
}

/// The group open, while the game is edited and it is one the scenario has.
pub(super) fn open_group(view: &SandboxView) -> Option<(GroupAt, &DraftGroupView)> {
    if view.mode != super::Mode::Edit {
        return None;
    }
    let draft = view.scenario_draft.as_ref()?;
    let at = draft.editing.group?;
    let group = draft
        .sides
        .iter()
        .find(|x| x.player == at.0)?
        .groups
        .get(at.1)?;
    Some((at, group))
}

/// `frames` as a length of game time: seconds under a minute, and minutes and seconds past it.
fn duration(frames: u32) -> String {
    let seconds = (frames + FRAMES_PER_SECOND / 2) / FRAMES_PER_SECOND;
    match seconds {
        0..60 => tr!("sandbox.groupSeconds", "{{seconds}} s", seconds = seconds),
        _ => format!("{}:{:02}", seconds / 60, seconds % 60),
    }
}

/// What a group does beyond its orders, worded short: only the reactions it has.
fn reactions(group: &DraftGroupView) -> String {
    let mut parts = Vec::new();
    if group.fight_back {
        parts.push(tr!("sandbox.groupFightsBack", "Fights back"));
    }
    if let Some((below, _)) = group.retreat {
        parts.push(tr!(
            "sandbox.groupRetreatsBelow",
            "Retreats below {{percent}}%",
            percent = below
        ));
    }
    if let Some(range) = group.chase {
        parts.push(tr_plural!(
            "sandbox.groupChases",
            u64::from(range),
            one = "Chases {{count}} tile",
            other = "Chases {{count}} tiles"
        ));
    }
    if let Some(every) = group.repeat_every {
        parts.push(tr!(
            "sandbox.groupRepeats",
            "Repeats every {{time}}",
            time = duration(every)
        ));
    }
    match parts.is_empty() {
        true => tr!("sandbox.groupNoReactions", "Keeps to its orders"),
        false => parts.join(" · "),
    }
}

/// How many units and orders a group has, worded short.
fn counts(group: &DraftGroupView) -> String {
    let units = tr_plural!(
        "sandbox.groupUnitCount",
        u64::from(group.units),
        one = "{{count}} unit",
        other = "{{count}} units"
    );
    let orders = tr_plural!(
        "sandbox.groupOrderCount",
        group.orders.len() as u64,
        one = "{{count}} order",
        other = "{{count}} orders"
    );
    format!("{units} · {orders}")
}

/// An outlined button as wide as `width`, disabled unless `enabled`.
fn button(ui: &mut Ui, label: &str, width: f32, enabled: bool) -> egui::Response {
    button_colored(ui, label, width, enabled, theme::TEXT_SECONDARY)
}

fn button_colored(
    ui: &mut Ui,
    label: &str,
    width: f32,
    enabled: bool,
    color: egui::Color32,
) -> egui::Response {
    ui.add_enabled_ui(enabled, |ui| {
        let spec = text::body(13.0, BodyWeight::Medium).with_color(color);
        widgets::chip_button(ui, &spec, label, vec2(width, CHIP_ROW))
    })
    .inner
}

/// The groups of a side following simple rules, each opening when clicked, or how to make one.
pub(super) fn side_groups(ui: &mut Ui, side: &DraftSideView, asked: &mut Vec<SandboxCommand>) {
    if side.groups.is_empty() {
        note(
            ui,
            &tr!(
                "sandbox.groupsNone",
                "Select some of this side's units and make a group of them: each group follows \
                 the orders you give it."
            ),
        );
        return;
    }
    for (index, group) in side.groups.iter().enumerate() {
        if group_row(ui, (side.player, index), group).clicked() {
            asked.push(edit(ScenarioEdit::OpenGroup(Some((side.player, index)))));
        }
    }
}

/// A row naming a group, how many units and orders it has and what it does beyond them, which
/// opens it when clicked. What it does goes on to a second line where one is too short for it, and
/// only past that is it cut, the whole of it then shown on hover.
fn group_row(ui: &mut Ui, at: GroupAt, group: &DraftGroupView) -> egui::Response {
    let width = ui.available_width();
    let summary = reactions(group);
    // Wrapped between the reactions rather than inside one.
    let unbroken = summary
        .split(" · ")
        .map(|part| part.replace(' ', "\u{a0}"))
        .collect::<Vec<_>>()
        .join(" · ");
    let summary_spec = text::body(12.0, BodyWeight::Regular).with_color(theme::TEXT_DIM);
    let mut summary_job = summary_spec.job_wrapped(&unbroken, width - 36.0);
    summary_job.wrap.max_rows = 2;
    let summary_galley = summary_spec.layout(ui.ctx(), summary_job);
    let one_line = summary_spec.galley(ui, "Ag").size().y;
    let height = 46.0 + (summary_galley.size().y - one_line).max(0.0);
    let (rect, _) = ui.allocate_exact_size(vec2(width, height), Sense::hover());
    let response = ui.interact(rect, Id::new(("sb_rules_group", at)), Sense::click());
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::CHIP_STROKE),
        StrokeKind::Inside,
    ));
    widgets::state_overlay(ui, &response, rect, corner_radius);
    widgets::focus_ring(ui, &response, rect, corner_radius);
    let color = match response.hovered() {
        true => theme::TEXT_PRIMARY,
        false => theme::TEXT_SECONDARY,
    };
    let chevron = pos2(rect.right() - 14.0, rect.center().y);
    ui.painter().add(Shape::line(
        vec![
            chevron + vec2(-3.0, -5.0),
            chevron + vec2(2.0, 0.0),
            chevron + vec2(-3.0, 5.0),
        ],
        Stroke::new(1.4, color),
    ));
    let left = rect.left() + 10.0;
    let right = rect.right() - 26.0;
    let counts_spec = text::body(12.5, BodyWeight::Regular).with_color(theme::TEXT_DIM);
    let counts = counts_spec.galley(ui, &counts(group));
    let top = rect.top() + 6.0;
    ui.painter().galley(
        pos2(right - counts.size().x, top),
        counts.clone(),
        counts_spec.color,
    );
    let name_spec = text::body(14.0, BodyWeight::Medium).with_color(color);
    let name = name_spec.layout(
        ui.ctx(),
        name_spec.job_truncated(&group.name, right - counts.size().x - 8.0 - left),
    );
    let cut = name.elided || summary_galley.elided;
    ui.painter().galley(pos2(left, top), name, name_spec.color);
    ui.painter().galley(
        pos2(left, rect.bottom() - 6.0 - summary_galley.size().y),
        summary_galley,
        summary_spec.color,
    );
    if cut {
        hint(ui, &response, &group.name, Some(&summary), &[]);
    }
    response
}

/// The selection's part in simple rules, for units of a computer's side: the way to make a group of
/// them.
pub(super) fn selection_section(
    ui: &mut Ui,
    view: &SandboxView,
    selection: &SelectionView,
    asked: &mut Vec<SandboxCommand>,
) {
    let Some(draft) = &view.scenario_draft else {
        return;
    };
    if view.player(selection.owner).is_none_or(|x| x.you) {
        return;
    }
    let full = draft.side(selection.owner).groups.len() >= MAX_GROUPS;
    section(ui, &tr!("sandbox.scenarioRules", "Simple rules"));
    let label = tr!("sandbox.groupNew", "New group from selection");
    let response = button(ui, &label, ui.available_width(), !full);
    let why = match full {
        true => tr!("sandbox.groupsFull", "A side has at most 16 groups."),
        false => tr!(
            "sandbox.groupNewNote",
            "Makes a group of these units, which follows the orders you give it at times of the \
             run. Their side follows simple rules from then on."
        ),
    };
    hint(ui, &response, &label, Some(&why), &[]);
    if response.clicked() {
        asked.push(edit(ScenarioEdit::NewGroup {
            player: selection.owner,
        }));
    }
}

/// The header's title and subtitle for the group open.
pub(super) fn header_text(view: &SandboxView) -> Option<(String, String)> {
    let ((player, _), group) = open_group(view)?;
    Some((
        group.name.clone(),
        tr!(
            "sandbox.groupSubtitle",
            "Simple rules · {{side}}",
            side = view.player_name(player)
        ),
    ))
}

/// The group open: its name, its units, its reactions and its orders.
pub(super) fn detail(
    ui: &mut Ui,
    state: &mut GroupsUi,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) {
    let Some((at, group)) = open_group(view) else {
        return;
    };
    let Some(draft) = &view.scenario_draft else {
        return;
    };
    let editing = draft.editing;
    let side_name = view.player_name(at.0);
    row(ui, CHIP_ROW + 4.0, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let back = icon_button(ui, Icon::Back, CHIP_ROW, true);
        hint(
            ui,
            &back,
            &tr!("sandbox.groupClose", "Close group"),
            Some(&tr!(
                "sandbox.groupCloseNote",
                "Orders given to this side are carried out again."
            )),
            &["Esc"],
        );
        if back.clicked() {
            state.reset();
            asked.push(edit(ScenarioEdit::OpenGroup(None)));
        }
        let mut typed = match &state.renaming {
            Some((renaming, typed)) if *renaming == at => typed.clone(),
            _ => group.name.clone(),
        };
        let field = ui
            .allocate_ui(vec2(ui.available_width(), CHIP_ROW + 4.0), |ui| {
                text_field(
                    ui,
                    Id::new(("sb_rules_group_name", at)),
                    &mut typed,
                    &tr!("sandbox.groupName", "Group name"),
                    MAX_NAME,
                )
            })
            .inner;
        if field.changed() || field.has_focus() {
            state.renaming = Some((at, typed.clone()));
        }
        // Committed from the buffer, once: a pass run again in the same frame sees the focus lost
        // too, with the buffer already taken.
        if field.lost_focus()
            && let Some((renaming, typed)) = state.renaming.take()
            && renaming == at
            && typed.trim() != group.name
            && !typed.trim().is_empty()
        {
            asked.push(edit(ScenarioEdit::RenameGroup {
                group: at,
                name: typed,
            }));
        }
    });

    units(ui, view, at, group, &editing, &side_name, asked);
    reactions_editor(ui, state, at, group, asked);
    orders(ui, at, group, &editing, asked);

    ui.add_space(4.0);
    let label = tr!("sandbox.groupDelete", "Delete group");
    let delete = button_colored(ui, &label, ui.available_width(), true, theme::TEXT_DANGER);
    hint(
        ui,
        &delete,
        &label,
        Some(&tr!(
            "sandbox.groupDeleteNote",
            "Its units keep still, as units in no group do."
        )),
        &[],
    );
    if delete.clicked() {
        state.reset();
        asked.push(edit(ScenarioEdit::RemoveGroup(at)));
    }
}

/// How many units the group has, and the ways to add the units selected to it, take them out, and
/// command its side.
fn units(
    ui: &mut Ui,
    view: &SandboxView,
    at: GroupAt,
    group: &DraftGroupView,
    editing: &GroupEditingView,
    side_name: &str,
    asked: &mut Vec<SandboxCommand>,
) {
    section(ui, &tr!("sandbox.groupUnits", "Units"));
    row(ui, 20.0, |ui| {
        ui.spacing_mut().item_spacing.x = 8.0;
        let (bar, _) = ui.allocate_exact_size(vec2(3.0, 14.0), Sense::hover());
        ui.painter().rect_filled(bar, 0.0, view.player_color(at.0));
        ui.label(text::body(13.0, BodyWeight::Medium).job(&tr_plural!(
            "sandbox.groupUnitsOnMap",
            u64::from(group.units),
            one = "{{count}} unit on the map",
            other = "{{count}} units on the map"
        )));
    });
    let selected = view.selection.as_ref().filter(|x| x.owner == at.0);
    let can_add = selected.is_some_and(|x| x.count as u32 > editing.selected_in_group);
    let can_remove = editing.selected_in_group > 0;
    chip_rows(ui, 2, 2, |ui, index, width| {
        let (label, enabled, why, change) = match index {
            0 => (
                tr!("sandbox.groupAddSelected", "Add selected"),
                can_add,
                tr!(
                    "sandbox.groupAddSelectedNote",
                    "Select units of {{side}} that aren't in this group.",
                    side = side_name
                ),
                ScenarioEdit::AddSelectedToGroup(at),
            ),
            _ => (
                tr!("sandbox.groupRemoveSelected", "Remove selected"),
                can_remove,
                tr!(
                    "sandbox.groupRemoveSelectedNote",
                    "Select units of this group to take them out of it."
                ),
                ScenarioEdit::RemoveSelectedFromGroup(at),
            ),
        };
        let response = ui
            .push_id(("sb_rules_group_units", index), |ui| {
                button(ui, &label, width, enabled)
            })
            .inner;
        hint(ui, &response, &label, Some(&why), &[]);
        if response.clicked() {
            asked.push(edit(change));
        }
    });
    if view.acting_as != Some(at.0) {
        let label = tr!(
            "sandbox.groupCommandSide",
            "Command as {{side}}",
            side = side_name
        );
        let response = button(ui, &label, ui.available_width(), true);
        hint(
            ui,
            &response,
            &label,
            Some(&tr!(
                "sandbox.groupCommandSideNote",
                "Select and order this side's units: orders given to the group are kept as its own."
            )),
            &[],
        );
        if response.clicked() {
            asked.push(SandboxCommand::ActAs(at.0));
        }
    }
}

/// A switch chip beside a stepper in one row: the chip turns a reaction on and off, the stepper
/// sets how much of it while it is on. Returns whether the chip was clicked and the step taken.
fn switch_and_stepper(
    ui: &mut Ui,
    id: Id,
    label: &str,
    on: bool,
    amount: &str,
    note: &str,
) -> (bool, i32) {
    row(ui, CHIP_ROW, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let width = (ui.available_width() - 6.0) * 0.5;
        let chip = choice_chip(ui, id, label, None, on, width);
        hint(ui, &chip, label, Some(note), &[]);
        let delta = ui
            .add_enabled_ui(on, |ui| {
                ui.push_id(id.with("amount"), |ui| {
                    widgets::stepper(ui, amount, vec2(width, CHIP_ROW))
                })
                .inner
            })
            .inner;
        (chip.clicked(), delta)
    })
}

/// What the group does beyond its orders: fight back, retreat, chase, and start its orders over.
fn reactions_editor(
    ui: &mut Ui,
    state: &mut GroupsUi,
    at: GroupAt,
    group: &DraftGroupView,
    asked: &mut Vec<SandboxCommand>,
) {
    section(ui, &tr!("sandbox.groupReactions", "Reactions"));
    let fight_label = tr!("sandbox.groupFightBack", "Fight back when attacked");
    let fight = choice_chip(
        ui,
        Id::new(("sb_rules_fight_back", at)),
        &fight_label,
        None,
        group.fight_back,
        ui.available_width(),
    );
    hint(
        ui,
        &fight,
        &fight_label,
        Some(&tr!(
            "sandbox.groupFightBackNote",
            "A unit hit by an enemy it can attack attacks back, the whole group with it, then \
             goes back to its order."
        )),
        &[],
    );
    if fight.clicked() {
        asked.push(edit(ScenarioEdit::SetFightBack {
            group: at,
            on: !group.fight_back,
        }));
    }

    let below = group.retreat.map_or(DEFAULT_RETREAT, |x| x.0);
    let (clicked, delta) = switch_and_stepper(
        ui,
        Id::new(("sb_rules_retreat", at)),
        &tr!("sandbox.groupRetreat", "Retreat below"),
        group.retreat.is_some(),
        &format!("{below}%"),
        &tr!(
            "sandbox.groupRetreatNote",
            "A unit below this share of its hit points and shields moves to the retreat point and \
             stays there."
        ),
    );
    if clicked {
        state.picking_retreat = false;
        asked.push(edit(ScenarioEdit::SetRetreat {
            group: at,
            below: match group.retreat {
                Some(_) => None,
                None => Some(DEFAULT_RETREAT),
            },
            at: None,
        }));
    }
    let stepped = step_retreat(below, delta);
    if group.retreat.is_some() && stepped != below {
        asked.push(edit(ScenarioEdit::SetRetreat {
            group: at,
            below: Some(stepped),
            at: None,
        }));
    }
    if group.retreat.is_some() {
        let label = tr!(
            "sandbox.groupRetreatPick",
            "Pick the retreat point on the map"
        );
        let pick = choice_chip(
            ui,
            Id::new(("sb_rules_retreat_pick", at)),
            &label,
            None,
            state.picking_retreat,
            ui.available_width(),
        );
        hint(
            ui,
            &pick,
            &label,
            Some(&tr!(
                "sandbox.groupRetreatPickNote",
                "The point is marked on the map while the group is open."
            )),
            &[],
        );
        if pick.clicked() {
            state.picking_retreat = !state.picking_retreat;
        }
        if state.picking_retreat {
            note(
                ui,
                &tr!(
                    "sandbox.groupRetreatPicking",
                    "Click the map where its units retreat to. Right-click or Esc to stop."
                ),
            );
        }
    }

    let range = group.chase.unwrap_or(DEFAULT_CHASE);
    let (clicked, delta) = switch_and_stepper(
        ui,
        Id::new(("sb_rules_chase", at)),
        &tr!("sandbox.groupChase", "Chase within"),
        group.chase.is_some(),
        &tr_plural!(
            "sandbox.groupTiles",
            u64::from(range),
            one = "{{count}} tile",
            other = "{{count}} tiles"
        ),
        &tr!(
            "sandbox.groupChaseNote",
            "Its units attack enemies that come this close to them."
        ),
    );
    if clicked {
        asked.push(edit(ScenarioEdit::SetChase {
            group: at,
            range: match group.chase {
                Some(_) => None,
                None => Some(DEFAULT_CHASE),
            },
        }));
    }
    let stepped = step_chase(range, delta);
    if group.chase.is_some() && stepped != range {
        asked.push(edit(ScenarioEdit::SetChase {
            group: at,
            range: Some(stepped),
        }));
    }
    if group.chase.is_some() {
        note(
            ui,
            &tr_plural!(
                "sandbox.groupChaseGivesUp",
                u64::from(range) * 2,
                one = "They give up beyond {{count}} tile.",
                other = "They give up beyond {{count}} tiles."
            ),
        );
    }

    let least = least_repeat_seconds(group);
    let seconds = group
        .repeat_every
        .map_or_else(|| default_repeat_seconds(group), seconds_of)
        .max(least);
    let (clicked, delta) = switch_and_stepper(
        ui,
        Id::new(("sb_rules_repeat", at)),
        &tr!("sandbox.groupRepeat", "Repeat every"),
        group.repeat_every.is_some(),
        &duration(seconds * FRAMES_PER_SECOND),
        &tr!(
            "sandbox.groupRepeatNote",
            "Its orders start over this often, timed from each start. It is longer than its last \
             order's time."
        ),
    );
    if clicked {
        asked.push(edit(ScenarioEdit::SetRepeat {
            group: at,
            every: match group.repeat_every {
                Some(_) => None,
                None => Some(seconds * FRAMES_PER_SECOND),
            },
        }));
    }
    let stepped = step_repeat(seconds, delta).max(least);
    if group.repeat_every.is_some() && stepped != seconds {
        asked.push(edit(ScenarioEdit::SetRepeat {
            group: at,
            every: Some(stepped * FRAMES_PER_SECOND),
        }));
    }
}

/// A retreat's share of health stepped once from `below`.
fn step_retreat(below: u8, delta: i32) -> u8 {
    match delta.signum() {
        1 => below.saturating_add(RETREAT_STEP).min(RETREAT_MAX),
        -1 => below.saturating_sub(RETREAT_STEP).max(RETREAT_MIN),
        _ => below,
    }
}

/// A chase's range stepped once from `range`.
fn step_chase(range: u8, delta: i32) -> u8 {
    match delta.signum() {
        1 => (range + 1).min(MAX_CHASE),
        -1 => range.saturating_sub(1).max(1),
        _ => range,
    }
}

/// How many whole seconds `frames` are, as orders are timed, rounded.
fn seconds_of(frames: u32) -> u32 {
    (frames + FRAMES_PER_SECOND / 2) / FRAMES_PER_SECOND
}

/// The fewest seconds a group's orders can start over every: past its last order, and at least one.
fn least_repeat_seconds(group: &DraftGroupView) -> u32 {
    let last = group.orders.iter().map(|x| x.frame).max().unwrap_or(0);
    (last / FRAMES_PER_SECOND + 1).max(1)
}

/// What a group's orders start over every once it is turned on: ten seconds past its last order,
/// rounded up to five.
fn default_repeat_seconds(group: &DraftGroupView) -> u32 {
    let last = group.orders.iter().map(|x| x.frame).max().unwrap_or(0);
    (last.div_ceil(FRAMES_PER_SECOND) + 10).div_ceil(5) * 5
}

/// How often orders start over, stepped once from `seconds`: by a second up to ten, by 5 up to two
/// minutes, by 15 up to ten, and by a minute after.
fn step_repeat(seconds: u32, delta: i32) -> u32 {
    let step = |s: u32| match s {
        0..10 => 1,
        10..120 => 5,
        120..600 => 15,
        _ => 60,
    };
    match delta.signum() {
        1 => (seconds + step(seconds)).min(MAX_SECONDS),
        -1 => seconds
            .saturating_sub(step(seconds.saturating_sub(1)))
            .max(1),
        _ => seconds,
    }
}

/// The group's orders, each selecting itself when clicked, and the order selected: its time, its
/// kind, and the way to delete it.
fn orders(
    ui: &mut Ui,
    at: GroupAt,
    group: &DraftGroupView,
    editing: &GroupEditingView,
    asked: &mut Vec<SandboxCommand>,
) {
    section(
        ui,
        &tr_plural!(
            "sandbox.groupOrders",
            group.orders.len() as u64,
            one = "Orders · {{count}}",
            other = "Orders · {{count}}"
        ),
    );
    note(
        ui,
        &tr!(
            "sandbox.groupOrdersNote",
            "Act as this side and give orders on the map: each is kept at the strip's time, \
             {{time}}.",
            time = clock_of_frames(editing.cursor)
        ),
    );
    chip_rows(ui, group.orders.len(), 2, |ui, index, width| {
        let order = &group.orders[index];
        let taken = editing.order == Some(index);
        let label = format!("{} · {}", clock_of_frames(order.frame), order.kind.label());
        let response = choice_chip(
            ui,
            Id::new(("sb_rules_order", at, index)),
            &label,
            None,
            taken,
            width,
        );
        hint(ui, &response, &label, None, &[]);
        if response.clicked() {
            asked.push(edit(ScenarioEdit::SelectOrder(match taken {
                true => None,
                false => Some(index),
            })));
        }
    });
    let Some((index, order)) = editing
        .order
        .and_then(|x| group.orders.get(x).map(|order| (x, order)))
    else {
        return;
    };
    section(
        ui,
        &tr!(
            "sandbox.groupOrderAt",
            "Order at {{time}}",
            time = clock_of_frames(order.frame)
        ),
    );
    row(ui, CHIP_ROW, |ui| {
        ui.spacing_mut().item_spacing.x = 6.0;
        let to_cursor_width = 96.0;
        let stepper_width = ui.available_width() - to_cursor_width - CHIP_ROW - 12.0;
        let delta = ui
            .push_id(("sb_rules_order_time", index), |ui| {
                widgets::stepper(
                    ui,
                    &clock_of_frames(order.frame),
                    vec2(stepper_width, CHIP_ROW),
                )
            })
            .inner;
        if delta != 0 {
            let frame = match delta > 0 {
                true => order.frame + FRAMES_PER_SECOND,
                false => order.frame.saturating_sub(FRAMES_PER_SECOND),
            };
            if frame != order.frame {
                asked.push(edit(ScenarioEdit::SetOrderFrame {
                    group: at,
                    order: index,
                    frame,
                }));
            }
        }
        let label = tr!("sandbox.groupOrderToCursor", "To cursor");
        let to_cursor = button(ui, &label, to_cursor_width, editing.cursor != order.frame);
        hint(
            ui,
            &to_cursor,
            &label,
            Some(&tr!(
                "sandbox.groupOrderToCursorNote",
                "Moves the order to the strip's time, {{time}}.",
                time = clock_of_frames(editing.cursor)
            )),
            &[],
        );
        if to_cursor.clicked() {
            asked.push(edit(ScenarioEdit::SetOrderFrame {
                group: at,
                order: index,
                frame: editing.cursor,
            }));
        }
        let delete = ui
            .push_id(("sb_rules_order_delete", index), |ui| {
                icon_button(ui, Icon::Delete, CHIP_ROW, true)
            })
            .inner;
        hint(
            ui,
            &delete,
            &tr!("sandbox.groupOrderDelete", "Delete order"),
            None,
            &[],
        );
        if delete.clicked() {
            asked.push(edit(ScenarioEdit::RemoveOrder {
                group: at,
                order: index,
            }));
        }
    });
    let choices = order.kind.choices();
    if choices.is_empty() {
        note(
            ui,
            &tr!(
                "sandbox.groupOrderKept",
                "{{kind}}: kept as it was given.",
                kind = order.kind.label()
            ),
        );
        return;
    }
    chip_rows(
        ui,
        choices.len(),
        choices.len(),
        |ui, choice_index, width| {
            let choice = choices[choice_index];
            let taken = choice.kind() == order.kind;
            let response = choice_chip(
                ui,
                Id::new(("sb_rules_order_kind", at, index, choice_index)),
                &choice.kind().label(),
                None,
                taken,
                width,
            );
            hint(ui, &response, &choice.kind().label(), None, &[]);
            if response.clicked() && !taken {
                asked.push(edit(ScenarioEdit::SetOrderKind {
                    group: at,
                    order: index,
                    kind: choice,
                }));
            }
        },
    );
}

/// How many frames the orders strip's timeline spans: a minute at the least, and enough for the
/// reference run, every order of the side's groups and a little past the last, the open group's
/// start over and the cursor.
fn timeline_frames(draft: &ScenarioDraftView, side: &DraftSideView, open: &DraftGroupView) -> u32 {
    let last_order = side
        .groups
        .iter()
        .flat_map(|x| x.orders.iter())
        .map(|x| x.frame + TIMELINE_PAST_LAST)
        .max()
        .unwrap_or(0);
    [
        MIN_TIMELINE,
        draft.reference_frames.unwrap_or(0),
        last_order,
        open.repeat_every.unwrap_or(0),
        draft.editing.cursor,
    ]
    .into_iter()
    .max()
    .unwrap_or(MIN_TIMELINE)
}

/// What a press on the orders track is aimed at.
#[derive(Copy, Clone, PartialEq, Debug)]
enum Aim {
    Order(usize),
    Frame(u32),
}

/// Draws the orders strip under the bar while a group is open, returning where it is.
pub(super) fn strip(
    ctx: &Context,
    view: &SandboxView,
    bar: &BarPlaces,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let (at, group) = open_group(view)?;
    let draft = view.scenario_draft.as_ref()?;
    let side = draft.side(at.0);
    let frames = timeline_frames(draft, &side, group);
    let editing = draft.editing;
    Some(strip_panel(
        ctx,
        "sb_sandbox_orders_strip",
        bar,
        |ui, width| {
            let start = ui.cursor().left();
            let name_width = 140.0;
            let (name_rect, name_response) =
                ui.allocate_exact_size(vec2(name_width, HEIGHT), Sense::hover());
            let name_spec = text::body(13.0, BodyWeight::Semibold);
            let name = name_spec.layout(ui.ctx(), name_spec.job_truncated(&group.name, name_width));
            ui.painter().galley(
                pos2(name_rect.left(), name_rect.center().y - name.size().y * 0.5),
                name,
                name_spec.color,
            );
            let title = tr!(
                "sandbox.groupStripTitle",
                "Orders of {{group}}",
                group = group.name
            );
            let strip_note = tr!(
                "sandbox.groupStripNote",
                "Click or drag the track to set the time new orders are kept at. Click an order's \
                 diamond to select it."
            );
            hint(ui, &name_response, &title, Some(&strip_note), &[]);
            let time_spec = text::numeral(14.0);
            ui.label(
                time_spec
                    .clone()
                    .with_color(BLUE99)
                    .job(&clock_of_frames(editing.cursor)),
            );
            let total = clock_of_frames(frames);
            let total_width = time_spec.galley(ui, &total).size().x;
            let track_width =
                (width - (ui.cursor().left() - start) - total_width - 16.0).max(120.0);
            match track(ui, &side, at, &editing, frames, track_width) {
                Some(Aim::Order(index)) => {
                    asked.push(edit(ScenarioEdit::SelectOrder(Some(index))));
                }
                Some(Aim::Frame(frame)) if frame != editing.cursor => {
                    asked.push(edit(ScenarioEdit::SetOrderCursor(frame)));
                }
                Some(Aim::Frame(_)) | None => (),
            }
            ui.label(time_spec.with_color(theme::TEXT_DIM).job(&total));
        },
    ))
}

/// The track: the frames of a run from left to right, every order of the side's groups as a diamond
/// on it (the open group's bright, the one selected lit, the rest faint), where the open group's
/// orders start over, and the cursor. Returns what a press asked for.
fn track(
    ui: &mut Ui,
    side: &DraftSideView,
    at: GroupAt,
    editing: &GroupEditingView,
    frames: u32,
    width: f32,
) -> Option<Aim> {
    let (rect, _) = ui.allocate_exact_size(vec2(width, HEIGHT), Sense::hover());
    let response = ui.interact(
        rect,
        Id::new("sb_rules_orders_track"),
        Sense::click_and_drag(),
    );
    let frames = frames.max(1);
    let x_of = |frame: u32| rect.left() + rect.width() * (frame.min(frames) as f32 / frames as f32);
    let frame_at = |x: f32| {
        (((x - rect.left()) / rect.width()).clamp(0.0, 1.0) * frames as f32).round() as u32
    };
    let painter = ui.painter();
    let mid = rect.center().y + 3.0;
    let bar = Rect::from_min_max(
        pos2(rect.left(), mid - BAR * 0.5),
        pos2(rect.right(), mid + BAR * 0.5),
    );
    painter.rect_filled(bar, BAR * 0.5, theme::alpha(BLUE80, 0.18));
    let open = side.groups.get(at.1);
    if let Some(every) = open.and_then(|x| x.repeat_every) {
        let x = x_of(every);
        painter.extend(Shape::dashed_line(
            &[pos2(x, rect.top() + 2.0), pos2(x, rect.bottom() - 2.0)],
            Stroke::new(1.5, theme::alpha(BLUE80, 0.8)),
            4.0,
            3.0,
        ));
    }
    for (group_index, group) in side.groups.iter().enumerate() {
        if group_index == at.1 {
            continue;
        }
        for order in &group.orders {
            paint_diamond(
                painter,
                pos2(x_of(order.frame), mid - 9.0),
                DIAMOND * 0.8,
                theme::alpha(GREY_BLUE80, 0.35),
            );
        }
    }
    let orders: &[DraftOrderView] = open.map_or(&[], |x| &x.orders);
    for (index, order) in orders.iter().enumerate() {
        let selected = editing.order == Some(index);
        let (size, fill) = match selected {
            true => (DIAMOND + 3.0, BLUE99),
            false => (DIAMOND, BLUE80),
        };
        paint_diamond(painter, pos2(x_of(order.frame), mid - 9.0), size, fill);
    }
    let head = x_of(editing.cursor);
    painter.line_segment(
        [
            pos2(head, rect.top() + 4.0),
            pos2(head, rect.bottom() - 2.0),
        ],
        Stroke::new(2.0, BLUE99),
    );
    let near = |x: f32| {
        orders
            .iter()
            .position(|order| (x_of(order.frame) - x).abs() <= MOMENT_REACH)
    };
    if let Some(pointer) = response.hover_pos() {
        let text = match near(pointer.x) {
            Some(index) => {
                let order = &orders[index];
                format!("{} · {}", clock_of_frames(order.frame), order.kind.label())
            }
            None => clock_of_frames(frame_at(pointer.x)),
        };
        response.clone().on_hover_text_at_pointer(text);
    }
    let pointer = response.interact_pointer_pos()?;
    if response.clicked()
        && let Some(index) = near(pointer.x)
    {
        return Some(Aim::Order(index));
    }
    if response.clicked() || response.dragged() || response.drag_stopped() {
        return Some(Aim::Frame(frame_at(pointer.x)));
    }
    None
}

/// Draws over the map what the open group's orders do and where its units retreat to, and takes the
/// click that picks the retreat point while it is being picked. Returns the part of the screen it
/// takes presses on.
pub(super) fn map_layer(
    ctx: &Context,
    state: &mut GroupsUi,
    view: &SandboxView,
    asked: &mut Vec<SandboxCommand>,
) -> Option<Rect> {
    let (at, group) = open_group(view)?;
    let editing = view.scenario_draft.as_ref()?.editing;
    let screen = ctx.viewport_rect();
    let world = Rect::from_min_max(screen.min, pos2(screen.right(), console_top(ctx, screen)));
    let painter = ctx
        .layer_painter(LayerId::new(Order::Background, Id::new("sb_rules_marks")))
        .with_clip_rect(world);
    let radius = TARGET_RADIUS * view.points_per_pixel;
    paint_orders(ctx, &painter, group, editing.order, radius);
    if let Some((below, point)) = group.retreat {
        paint_point(
            ctx,
            &painter,
            point,
            &tr!(
                "sandbox.groupRetreatMark",
                "Retreat · below {{percent}}%",
                percent = below
            ),
        );
    }
    if !state.picking_retreat {
        return None;
    }
    let below = group.retreat.map_or(DEFAULT_RETREAT, |x| x.0);
    Area::new(Id::new("sb_rules_field"))
        .order(Order::Background)
        .constrain(false)
        .fixed_pos(world.min)
        .show(ctx, |ui| {
            let response = ui.allocate_rect(world, Sense::click());
            if let Some(pointer) = ctx.pointer_hover_pos().filter(|x| world.contains(*x)) {
                paint_point(
                    ctx,
                    ui.painter(),
                    pointer,
                    &tr!("sandbox.groupRetreatHere", "Retreat here"),
                );
            }
            if response.secondary_clicked() {
                state.picking_retreat = false;
                return;
            }
            if response.clicked()
                && let Some(point) = response.interact_pointer_pos()
            {
                state.picking_retreat = false;
                asked.push(edit(ScenarioEdit::SetRetreat {
                    group: at,
                    below: Some(below),
                    at: Some(point),
                }));
            }
        });
    Some(world)
}

/// The open group's orders over the map: the one selected as an arrow from where the group stands
/// to where it sends it with a ring there, or a ring around the group for one that sends it
/// nowhere; the others as faint rings at their targets.
fn paint_orders(
    ctx: &Context,
    painter: &Painter,
    group: &DraftGroupView,
    selected: Option<usize>,
    radius: f32,
) {
    let faint = theme::alpha(BLUE80, 0.4);
    for (index, order) in group.orders.iter().enumerate() {
        if Some(index) == selected {
            continue;
        }
        if let Some(target) = order.target {
            painter.circle_stroke(target, radius * 0.6, Stroke::new(1.5, faint));
            painter.circle_filled(target, 3.0, faint);
        }
    }
    let Some(order) = selected.and_then(|x| group.orders.get(x)) else {
        return;
    };
    let ink = BLUE80;
    match (order.target, group.centre) {
        (Some(target), centre) => {
            if let Some(centre) = centre.filter(|x| x.distance(target) > radius) {
                let to = target + (centre - target).normalized() * radius;
                let path = MomentView {
                    frame: order.frame,
                    window: 0,
                    caption: None,
                    marks: vec![MarkView::Path {
                        points: vec![centre, to],
                    }],
                    up: true,
                    hinted: true,
                    result: None,
                };
                paint_marks(ctx, painter, &path, ink, 1.0);
            }
            painter.circle_filled(target, radius, theme::alpha(BLUE60, 0.12));
            painter.circle_stroke(target, radius, Stroke::new(2.5, ink));
            painter.circle_filled(target, 4.0, ink);
        }
        (None, Some(centre)) => {
            painter.circle_stroke(centre, radius * 1.5, Stroke::new(2.5, ink));
        }
        (None, None) => (),
    }
}

/// A point marked on the map with a label beside it.
fn paint_point(ctx: &Context, painter: &Painter, at: Pos2, label: &str) {
    painter.circle_filled(at, 6.0, BLUE60);
    painter.circle_stroke(at, 6.0, Stroke::new(1.5, BLUE99));
    painter.circle_stroke(at, 12.0, Stroke::new(1.0, theme::alpha(BLUE80, 0.6)));
    let spec = text::body(12.0, BodyWeight::Semibold).with_color(BLUE99);
    let galley = spec.layout(ctx, spec.job(label));
    let pill = Rect::from_min_size(at + vec2(16.0, -10.0), galley.size() + vec2(12.0, 4.0));
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    painter.rect_filled(pill, corner_radius, theme::alpha(BLUE10, 0.9));
    painter.add(Shape::rect_stroke(
        pill,
        corner_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.6)),
        StrokeKind::Inside,
    ));
    painter.galley(pill.min + vec2(6.0, 2.0), galley, spec.color);
}

/// The line above the console while a group is open in Select: how to give it orders.
pub(super) fn tool_hint_text(view: &SandboxView) -> Option<String> {
    let ((player, _), _) = open_group(view)?;
    let cursor = view.scenario_draft.as_ref()?.editing.cursor;
    let side = view.player_name(player);
    Some(match view.acting_as == Some(player) {
        true => tr!(
            "sandbox.hintGroupOrders",
            "Orders you give {{side}}'s units are kept for the group at {{time}} · Esc closes the \
             group",
            side = side,
            time = clock_of_frames(cursor)
        ),
        false => tr!(
            "sandbox.hintGroupActAs",
            "Click one of {{side}}'s units to give the group orders · Esc closes the group",
            side = side
        ),
    })
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_retreat_steps_by_five_within_its_range() {
        assert_eq!(step_retreat(30, 1), 35);
        assert_eq!(step_retreat(5, -1), 5);
        assert_eq!(step_retreat(95, 1), 95);
    }

    #[test]
    fn a_repeat_starts_ten_seconds_past_the_last_order_rounded_to_five() {
        let mut group = DraftGroupView::default();
        assert_eq!(default_repeat_seconds(&group), 10);
        group.orders.push(DraftOrderView {
            frame: 24 * 12 + 3,
            kind: GroupOrderKind::Move,
            target: None,
        });
        assert_eq!(default_repeat_seconds(&group), 25);
        assert_eq!(least_repeat_seconds(&group), 13);
    }

    #[test]
    fn a_repeat_steps_finer_where_it_is_short() {
        assert_eq!(step_repeat(1, -1), 1);
        assert_eq!(step_repeat(9, 1), 10);
        assert_eq!(step_repeat(10, -1), 9);
        assert_eq!(step_repeat(30, 1), 35);
    }

    #[test]
    fn a_reaction_summary_names_only_what_is_on() {
        let group = DraftGroupView {
            fight_back: true,
            retreat: Some((30, pos2(0.0, 0.0))),
            chase: Some(7),
            repeat_every: Some(720),
            ..DraftGroupView::default()
        };
        assert_eq!(
            reactions(&group),
            "Fights back · Retreats below 30% · Chases 7 tiles · Repeats every 30 s"
        );
        let quiet = DraftGroupView::default();
        assert_eq!(reactions(&quiet), "Keeps to its orders");
    }

    #[test]
    fn an_order_switches_only_within_its_set() {
        assert_eq!(GroupOrderKind::Patrol.choices().len(), 3);
        assert_eq!(
            GroupOrderKind::Stop.choices(),
            [OrderChoice::Hold, OrderChoice::Stop]
        );
        assert!(GroupOrderKind::AttackUnit.choices().is_empty());
    }
}
