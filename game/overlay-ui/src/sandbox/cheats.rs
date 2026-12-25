//! The cheats, docked at the right edge of the screen: the switches that go for the whole game,
//! then what the person or their enemies have in minerals, gas, upgrades and technologies.

use egui::{Area, Context, Id, Order, Rect, Response, Sense, Ui, pos2, vec2};

use super::controls::{
    ROW, check_chip, check_width, close_button, docked_frame, scrolled_body, text_button,
};
use super::palette::{SpawnRace, Tiles, race_tabs};
use super::research::research_grid;
use super::sides::{self, Picked, Side};
use super::{Cheat, EDGE_GAP, RESOURCE_AMOUNTS, SandboxCommand, SandboxUi, SandboxView, hint, row};
use crate::kit::text::{self, BodyWeight};
use crate::kit::widgets;
use crate::tr;

/// How wide the panel is, and its padding.
const WIDTH: f32 = 344.0;
const PAD: f32 = 12.0;

/// The room between the panel's rows.
const GAP: f32 = 8.0;

/// The room between buttons in a row.
const BUTTON_GAP: f32 = 6.0;

/// The height of the row naming the panel.
const TITLE_HEIGHT: f32 = 24.0;

/// The height of the tabs over the upgrades.
const TAB_HEIGHT: f32 = 26.0;

/// Whose possessions the panel is on.
#[derive(Default)]
pub(super) struct CheatsUi {
    side: Option<Side>,
    enemy: Option<Picked>,
    /// The race whose upgrades are listed, or `None` for the player's own.
    race: Option<SpawnRace>,
    /// The race whose upgrades the last frame listed, or would have.
    pub(super) listed: Option<SpawnRace>,
}

impl CheatsUi {
    fn side(&self, view: &SandboxView) -> Side {
        self.side
            .filter(|_| view.enemies().next().is_some())
            .unwrap_or(Side::You)
    }

    /// The enemy picked, or all of them.
    fn enemy(&self, view: &SandboxView) -> Picked {
        let first = || {
            view.enemies()
                .next()
                .map_or(Picked::All, |x| Picked::Player(x.id))
        };
        match self.enemy {
            Some(Picked::Player(id)) if !view.enemies().any(|x| x.id == id) => first(),
            Some(picked) => picked,
            None => first(),
        }
    }

    /// The players the panel's buttons are for.
    fn players(&self, view: &SandboxView) -> Vec<u8> {
        match (self.side(view), self.enemy(view)) {
            (Side::Enemies, Picked::All) => view.enemies().map(|x| x.id).collect(),
            (Side::Enemies, Picked::Player(id)) => vec![id],
            _ => view.you().map(|x| x.id).into_iter().collect(),
        }
    }

    fn pick(&mut self, side: Side, enemy: Option<Picked>) {
        self.side = Some(side);
        self.enemy = enemy.or(self.enemy);
        self.race = None;
    }

    /// Lists `player`'s upgrades of `race`.
    pub(super) fn show_research(&mut self, player: u8, you: bool, race: SpawnRace) {
        match you {
            true => self.pick(Side::You, None),
            false => self.pick(Side::Enemies, Some(Picked::Player(player))),
        }
        self.race = Some(race);
        self.listed = Some(race);
    }

    /// Shows what all the enemies have at once.
    pub(super) fn show_all_enemies(&mut self) {
        self.pick(Side::Enemies, Some(Picked::All));
    }

    /// Notes the race whose upgrades the panel lists, for the host to say what they are.
    pub(super) fn note_listed(&mut self, view: &SandboxView) {
        let own = || match self.players(view)[..] {
            [id] => view.player(id).and_then(|x| x.race),
            _ => None,
        };
        self.listed = self.race.or_else(own).or(Some(SpawnRace::Terran));
    }
}

/// Draws the cheats from `top` down, as tall as they are where the screen has the room. Returns
/// where they are.
pub(super) fn draw(
    ctx: &Context,
    sandbox: &mut SandboxUi,
    view: &SandboxView,
    screen: Rect,
    top: f32,
    asked: &mut Vec<SandboxCommand>,
) -> Rect {
    let origin = pos2(screen.right() - EDGE_GAP - WIDTH, top);
    let content = WIDTH - PAD * 2.0;
    let height = screen.bottom() - EDGE_GAP - top - PAD * 2.0 - TITLE_HEIGHT - GAP;
    let edge = sandbox.cheats.side(view).panel_edge();
    let shown = Area::new(Id::new("sb_sandbox_cheats"))
        .order(Order::Middle)
        .constrain(false)
        .fixed_pos(origin)
        .show(ctx, |ui| {
            docked_frame(ui, vec2(PAD, PAD), edge, |ui| {
                ui.set_width(content);
                ui.spacing_mut().item_spacing = vec2(0.0, GAP);
                if title(ui).clicked() {
                    sandbox.show_cheats(false);
                }
                scrolled_body(ui, "sb_sandbox_cheats_body", content, height, |ui| {
                    ui.spacing_mut().item_spacing = vec2(0.0, GAP);
                    switches(ui, view, asked);
                    widgets::divider(ui);
                    let tiles = Tiles::for_research(content, screen.height());
                    possessions(ui, &mut sandbox.cheats, view, tiles, asked);
                });
            })
        });
    shown.inner
}

/// The panel's name, and the way to close it, whose response this returns.
fn title(ui: &mut Ui) -> Response {
    row(ui, TITLE_HEIGHT, |ui| {
        let width = ui.available_width() - TITLE_HEIGHT;
        let (rect, _) = ui.allocate_exact_size(vec2(width, TITLE_HEIGHT), Sense::hover());
        let galley = text::player_name(20.0).galley(ui, &tr!("sandbox.cheats", "Cheats"));
        let at = pos2(rect.left(), rect.center().y - galley.size().y * 0.5);
        text::paint(ui.painter(), at, galley);
        let close = close_button(ui, Id::new("sb_sandbox_cheats_close"), TITLE_HEIGHT);
        hint(ui, &close, &tr!("sandbox.close", "Close"), None, &["Esc"]);
        close
    })
}

/// The cheats that go for the whole game, two to a row: the person's own, then those that help
/// their enemies as well. Each column is as wide as its longest name needs, and they share the room
/// left over.
fn switches(ui: &mut Ui, view: &SandboxView, asked: &mut Vec<SandboxCommand>) {
    let (everyones, own): (Vec<_>, Vec<_>) = view
        .cheats
        .iter()
        .copied()
        .partition(|(cheat, _)| cheat.helps_everyone());
    let [first, second] = [0, 1].map(|column| {
        let rows = own.chunks(2).chain(everyones.chunks(2));
        let widths = rows
            .filter_map(|x| x.get(column))
            .map(|(cheat, _)| check_width(ui.ctx(), &cheat.label()));
        widths.fold(0.0, f32::max)
    });
    let room = ui.available_width() - BUTTON_GAP;
    let first = first + (room - first - second) * 0.5;
    let widths = [first, room - first];
    let mut rows = |ui: &mut Ui, cheats: &[(Cheat, bool)]| {
        ui.scope(|ui| {
            ui.spacing_mut().item_spacing.y = BUTTON_GAP;
            for pair in cheats.chunks(2) {
                row(ui, ROW, |ui| {
                    ui.spacing_mut().item_spacing.x = BUTTON_GAP;
                    for (&(cheat, on), width) in pair.iter().zip(widths) {
                        let id = Id::new(("sb_sandbox_cheat", cheat as u8));
                        let note = cheat.description();
                        let chip = check_chip(ui, id, &cheat.label(), on, width, note.as_deref());
                        if chip.clicked() {
                            asked.push(SandboxCommand::SetCheat { cheat, on: !on });
                        }
                    }
                });
            }
        });
    };
    rows(ui, &own);
    if view.enemies().next().is_some() && !everyones.is_empty() {
        heading(ui, &tr!("sandbox.forAllPlayers", "For all players"));
    }
    rows(ui, &everyones);
}

/// The id of the button that adds the amount at `index` of [`RESOURCE_AMOUNTS`].
pub(super) fn amount_id(index: usize) -> Id {
    Id::new(("sb_sandbox_amount", index))
}

/// What the panel's other buttons do.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub(super) enum Button {
    ResetResources,
    MaxOut,
    ResetResearch,
}

/// The id `button` answers to.
pub(super) fn button_id(button: Button) -> Id {
    Id::new(("sb_sandbox_cheats_button", button))
}

/// What the person or their enemies have, and the buttons that change it.
fn possessions(
    ui: &mut Ui,
    state: &mut CheatsUi,
    view: &SandboxView,
    tiles: Tiles,
    asked: &mut Vec<SandboxCommand>,
) {
    let enemies = view.enemies().count();
    if enemies > 0 {
        let width = ui.available_width();
        let both = [Side::You, Side::Enemies];
        let taken = state.side(view);
        if let Some(side) = sides::switch(ui, "cheats", &both, taken, enemies, width) {
            state.pick(side, None);
        }
    }
    if state.side(view) == Side::Enemies {
        let enemy = state.enemy(view);
        if enemies > 1
            && let Some(picked) = sides::enemy_squares(ui, "cheats", view, true, enemy)
        {
            state.pick(Side::Enemies, Some(picked));
        }
        sides::name_row(ui, view, state.enemy(view), true);
    }
    let players = state.players(view);
    let mut ask = |command: &dyn Fn(u8) -> SandboxCommand| {
        asked.extend(players.iter().map(|&player| command(player)));
    };
    let reset = tr!("sandbox.reset", "Reset");

    heading(ui, &tr!("sandbox.mineralsAndGas", "Minerals and gas"));
    row(ui, ROW, |ui| {
        ui.spacing_mut().item_spacing.x = BUTTON_GAP;
        let width = (ui.available_width() - BUTTON_GAP * 3.0) / 4.0;
        for (index, amount) in RESOURCE_AMOUNTS.into_iter().enumerate() {
            let label = format!("+{}", super::thousands(amount));
            let spec = text::numeral(15.0);
            if text_button(ui, amount_id(index), &spec, &label, width, None).clicked() {
                ask(&|player| SandboxCommand::AddResources { player, amount });
            }
        }
        let note = tr!(
            "sandbox.resetResourcesNote",
            "Back to the minerals and gas from the start of the demo."
        );
        let id = button_id(Button::ResetResources);
        if text_button(ui, id, &word_spec(), &reset, width, Some(&note)).clicked() {
            ask(&|player| SandboxCommand::ResetResources { player });
        }
    });

    ui.add_space(2.0);
    heading(ui, &tr!("sandbox.upgrades", "Upgrades"));
    row(ui, ROW, |ui| {
        ui.spacing_mut().item_spacing.x = BUTTON_GAP;
        let short = (ui.available_width() - BUTTON_GAP * 3.0) / 4.0;
        let long = ui.available_width() - BUTTON_GAP - short;
        let label = tr!("sandbox.maxOutUpgrades", "Max out all upgrades");
        let note = tr!(
            "sandbox.maxOutUpgradesNote",
            "Every upgrade and ability of all three races."
        );
        let id = button_id(Button::MaxOut);
        if text_button(ui, id, &word_spec(), &label, long, Some(&note)).clicked() {
            ask(&|player| SandboxCommand::MaxOutResearch { player });
        }
        let note = tr!(
            "sandbox.resetUpgradesNote",
            "Back to the upgrades from the start of the demo."
        );
        let id = button_id(Button::ResetResearch);
        if text_button(ui, id, &word_spec(), &reset, short, Some(&note)).clicked() {
            ask(&|player| SandboxCommand::ResetResearch { player });
        }
    });

    state.note_listed(view);
    let [player] = players[..] else {
        return;
    };
    if let (Some(player), Some(race)) = (view.player(player), state.listed) {
        if let Some(picked) = race_tabs(ui, "research", race, TAB_HEIGHT) {
            state.race = Some(picked);
            state.note_listed(view);
        }
        research_grid(ui, view, player, tiles, asked);
    }
}

/// The heading over a group of the panel's buttons.
fn heading(ui: &mut Ui, label: &str) {
    ui.label(text::column_label().job(label));
}

fn word_spec() -> text::TextSpec {
    text::body(12.5, BodyWeight::Medium)
}
