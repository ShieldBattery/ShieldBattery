//! The strip over the console that changes the units selected, while the unit palette is out: their
//! shields, health and energy, what minerals and gas hold, their upgrades, copying them, giving them
//! to another player, and removing them. What is selected is on the game's own console right under
//! it, so it doesn't say.

use egui::{Align, Area, Color32, Context, Id, Order, Rect, Sense, Ui, Vec2, pos2, vec2};

use super::bar::Menu;
use super::controls::{
    ChipSpec, DIVIDER_WIDTH, ROW, SliderSpec, docked_frame, text_button, upright_divider,
};
use super::icons::Icon;
use super::palette::Tiles;
use super::research::unit_upgrade_grid;
use super::sides::{SQUARE, SQUARES_HEIGHT, Square, square};
use super::{
    EDGE_GAP, Hand, ITEM_GAP, NEUTRAL_PLAYER, PlayerView, SandboxCommand, SandboxUi, SandboxView,
    SelectionView, hint, row, thousands,
};
use crate::colors::BLUE80;
use crate::kit::text::{self, BodyWeight};
use crate::kit::theme;
use crate::kit::widgets::{self, MenuSide};
use crate::net_quality::DESIGN_HEIGHT;
use crate::tr;

/// The keycap of the key that removes the selection.
const REMOVE_KEY: &str = "Delete";

/// How far the strip stands off the bottom of a 1080-point-tall screen, over the console's middle,
/// and how far left of the screen's middle that is.
const BOTTOM: f32 = 298.0;
const LEFT_OF_MIDDLE: f32 = 102.0;

/// The strip's padding.
const PAD: Vec2 = vec2(10.0, 8.0);

/// How wide a slider is, where the screen is short of room, and where it has next to none.
const SLIDER: f32 = 142.0;
const SHORT_SLIDER: f32 = 100.0;
const SHORTEST_SLIDER: f32 = 70.0;

/// The room between a slider and what is beside it.
const SLIDER_GAP: f32 = 16.0;

/// The room between the sliders and the buttons where they are in two rows.
const STACK_GAP: f32 = 6.0;

/// The most that can be left in a mineral field or geyser, by the slider, and its step.
const MOST_RESOURCES: u32 = 5000;
const RESOURCES_STEP: u32 = 50;

const ENERGY: Color32 = Color32::from_rgb(177, 140, 255);
const RESOURCES: Color32 = Color32::from_rgb(110, 190, 255);

/// The strip's controls.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub(super) enum StripControl {
    Shields,
    Health,
    Energy,
    Resources,
    Upgrades,
    Copy,
    Give,
    GiveToYou,
    GiveToNeutral,
    Remove,
}

/// The id `control` answers to.
pub(super) fn strip_id(control: StripControl) -> Id {
    Id::new(("sb_sandbox_strip", control))
}

/// What marks the squares of the menu of whom to give units to.
pub(super) const GIVE_SQUARES: &str = "give";

/// How the strip's controls fit in the room there is.
#[derive(Copy, Clone, PartialEq, Debug)]
struct Fit {
    slider: f32,
    names: bool,
    key: bool,
    /// Whether the buttons are in a row of their own under the sliders.
    stacked: bool,
    width: f32,
}

impl Fit {
    /// How tall what the strip holds is.
    fn height(&self) -> f32 {
        match self.stacked {
            true => theme::HIT_PANEL * 2.0 + STACK_GAP,
            false => theme::HIT_PANEL,
        }
    }
}

/// What the strip has for the units selected.
#[derive(Copy, Clone)]
struct Holds {
    sliders: usize,
    upgrades: bool,
    give: bool,
}

/// The names of the strip's buttons.
struct Names {
    upgrades: String,
    copy: String,
    give: String,
    remove: String,
}

impl Names {
    fn new() -> Names {
        Names {
            upgrades: tr!("sandbox.upgrades", "Upgrades"),
            copy: tr!("sandbox.copy", "Copy"),
            give: tr!("sandbox.giveTo", "Give to"),
            remove: tr!("sandbox.remove", "Remove"),
        }
    }
}

/// The roomiest way to fit what the strip `holds` in `room`: the sliders shorten first, then the
/// names of the buttons go, then the keycap, then the sliders shorten once more, and last the
/// buttons go under the sliders, with whatever of that there is room for again.
fn fit(ctx: &Context, names: &Names, holds: Holds, room: f32) -> Fit {
    let count = holds.sliders as f32;
    let width = |slider: f32, named: bool, key: bool, stacked: bool| {
        let mut buttons = vec![
            bare(Icon::Copy).label(named.then_some(&*names.copy)),
            bare(Icon::Delete)
                .label(named.then_some(&*names.remove))
                .key(key.then_some(REMOVE_KEY)),
        ];
        if holds.upgrades {
            let upgrades = bare(Icon::Upgrades).label(named.then_some(&*names.upgrades));
            buttons.push(upgrades.chevron());
        }
        if holds.give {
            let give = bare(Icon::Give).label(named.then_some(&*names.give));
            buttons.push(give.chevron());
        }
        let chips: f32 = buttons.iter().map(|x| x.width(ctx) + ITEM_GAP).sum();
        let sliders = count * (slider + SLIDER_GAP);
        match stacked {
            true => (sliders - SLIDER_GAP).max(chips - ITEM_GAP),
            false => sliders + DIVIDER_WIDTH + chips,
        }
    };
    let ways = [
        (SLIDER, true, true, false),
        (SHORT_SLIDER, true, true, false),
        (SHORT_SLIDER, false, true, false),
        (SHORT_SLIDER, false, false, false),
        (SHORTEST_SLIDER, false, false, false),
        (SHORT_SLIDER, true, true, true),
        (SHORT_SLIDER, true, false, true),
        (SHORT_SLIDER, false, true, true),
        (SHORT_SLIDER, false, false, true),
        (SHORTEST_SLIDER, false, false, true),
    ];
    let fits = ways.map(|(slider, names, key, stacked)| Fit {
        slider,
        names,
        key,
        stacked,
        width: width(slider, names, key, stacked),
    });
    let roomiest = fits.into_iter().find(|fit| fit.width <= room);
    roomiest.unwrap_or(fits[ways.len() - 1])
}

/// Where the strip's buttons that open a menu are, for the menu to hang off.
#[derive(Copy, Clone, Default)]
struct Anchors {
    upgrades: Option<Rect>,
    give: Option<Rect>,
}

fn bare(icon: Icon) -> ChipSpec<'static> {
    ChipSpec::new(Id::NULL, icon)
}

impl SandboxUi {
    /// Draws the strip for the units selected, between `left` and `right`. Returns the screen
    /// rects it owns.
    pub(super) fn draw_strip(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        selection: &SelectionView,
        (left, right): (f32, f32),
        asked: &mut Vec<SandboxCommand>,
    ) -> Vec<Rect> {
        let screen = ctx.viewport_rect();
        let scale = screen.height() / DESIGN_HEIGHT;
        let bottom = screen.bottom() - BOTTOM * scale;
        let middle = screen.center().x - LEFT_OF_MIDDLE * scale;
        let room = right - left - PAD.x * 2.0;
        let sliders = usize::from(selection.max_hit_points > 0)
            + usize::from(selection.shields.is_some())
            + usize::from(selection.energy.is_some())
            + usize::from(selection.resources.is_some());
        let holds = Holds {
            sliders,
            upgrades: !selection.upgrades.is_empty(),
            give: view.can_give && selection.resources.is_none(),
        };
        let names = Names::new();
        let fit = fit(ctx, &names, holds, room);
        let height = fit.height() + PAD.y * 2.0;
        let width = fit.width + PAD.x * 2.0;
        let x = (middle - width * 0.5).clamp(left, (right - width).max(left));
        let mut anchors = Anchors::default();
        let rect = Area::new(Id::new("sb_sandbox_strip"))
            .order(Order::Middle)
            .constrain(false)
            .fixed_pos(pos2(x, bottom - height))
            .show(ctx, |ui| {
                docked_frame(ui, PAD, theme::TIER0_STROKE, |ui| {
                    ui.set_width(fit.width);
                    ui.spacing_mut().item_spacing.y = STACK_GAP;
                    row(ui, theme::HIT_PANEL, |ui| {
                        ui.spacing_mut().item_spacing.x = SLIDER_GAP;
                        strip_sliders(ui, selection, fit.slider, asked);
                        if !fit.stacked {
                            ui.spacing_mut().item_spacing.x = ITEM_GAP;
                            upright_divider(ui);
                            anchors = self.strip_buttons(ui, view, selection, &names, fit, asked);
                        }
                    });
                    if fit.stacked {
                        row(ui, theme::HIT_PANEL, |ui| {
                            ui.spacing_mut().item_spacing.x = ITEM_GAP;
                            anchors = self.strip_buttons(ui, view, selection, &names, fit, asked);
                        });
                    }
                })
            })
            .inner;
        let mut rects = vec![rect];
        match self.menu {
            Some(Menu::Upgrades) => match anchors.upgrades {
                Some(anchor) => rects.push(self.upgrades_menu(ctx, selection, anchor, asked)),
                None => self.menu = None,
            },
            Some(Menu::GiveTo) => match anchors.give {
                Some(anchor) => {
                    rects.push(self.give_menu(ctx, view, selection.owner, anchor, asked));
                }
                None => self.menu = None,
            },
            _ => (),
        }
        rects
    }

    /// Upgrades, Copy, Give to and Remove. Returns where those that open a menu are.
    fn strip_buttons(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        selection: &SelectionView,
        names: &Names,
        fit: Fit,
        asked: &mut Vec<SandboxCommand>,
    ) -> Anchors {
        fn named(name: &str, fit: Fit) -> Option<&str> {
            fit.names.then_some(name)
        }
        let upgrades = (!selection.upgrades.is_empty()).then(|| {
            let note = tr!(
                "sandbox.unitUpgradesNote",
                "Changes the upgrades of just the selected units."
            );
            let id = strip_id(StripControl::Upgrades);
            let chip = ChipSpec::new(id, Icon::Upgrades).label(named(&names.upgrades, fit));
            self.menu_chip(ui, chip, Menu::Upgrades, &names.upgrades, &note)
        });
        let copies: Vec<(u16, u8)> = selection
            .kinds
            .iter()
            .copied()
            .filter(|&(unit_id, _)| view.unit(unit_id).is_some())
            .collect();
        let copy = ChipSpec::new(strip_id(StripControl::Copy), Icon::Copy)
            .label(named(&names.copy, fit))
            .enabled(view.can_spawn && !copies.is_empty())
            .show(ui);
        let note = tr!("sandbox.copyNote", "Takes the same units in hand to place.");
        hint(ui, &copy, &names.copy, Some(&note), &[]);
        if copy.clicked() {
            self.take_copies(&copies, selection.owner, view);
        }
        let give = (view.can_give && selection.resources.is_none()).then(|| {
            let note = tr!(
                "sandbox.giveToNote",
                "Changes who the selected units belong to."
            );
            let id = strip_id(StripControl::Give);
            let chip = ChipSpec::new(id, Icon::Give).label(named(&names.give, fit));
            self.menu_chip(ui, chip, Menu::GiveTo, &names.give, &note)
        });
        let remove = ChipSpec::new(strip_id(StripControl::Remove), Icon::Delete)
            .label(named(&names.remove, fit))
            .key(fit.key.then_some(REMOVE_KEY))
            .enabled(view.can_remove)
            .danger()
            .show(ui);
        hint(ui, &remove, &names.remove, None, &[REMOVE_KEY]);
        if remove.clicked() {
            asked.push(SandboxCommand::RemoveSelection);
        }
        Anchors { upgrades, give }
    }

    /// `chip` as one that opens `menu`, `name` and `note` saying what for while it is closed. Returns
    /// where it is.
    fn menu_chip(
        &mut self,
        ui: &mut Ui,
        chip: ChipSpec<'_>,
        menu: Menu,
        name: &str,
        note: &str,
    ) -> Rect {
        let open = self.menu == Some(menu);
        let response = chip.chevron().lit(open).show(ui);
        if !open {
            hint(ui, &response, name, Some(note), &[]);
        }
        if response.clicked() {
            self.menu = (!open).then_some(menu);
        }
        response.rect
    }

    /// Takes `copies` in hand, the kinds of a selection of `owner`'s and how many there are of
    /// each, to place for the same player.
    fn take_copies(&mut self, copies: &[(u16, u8)], owner: u8, view: &SandboxView) {
        let Some(&(first, count)) = copies.first() else {
            return;
        };
        self.palette.pick_owner(owner, first, view);
        match copies {
            [_] => {
                self.palette.set_count(count);
                self.hold(Hand::Unit(first));
            }
            _ => self.hold(Hand::Copies(copies.to_vec())),
        }
    }

    /// The upgrades of the units selected, which stay up as they are pressed. Returns where the menu
    /// is.
    fn upgrades_menu(
        &mut self,
        ctx: &Context,
        selection: &SelectionView,
        anchor: Rect,
        asked: &mut Vec<SandboxCommand>,
    ) -> Rect {
        /// The room the menu's own edge takes on both sides.
        const EDGES: f32 = 12.0;
        let (tiles, width) = Tiles::in_menu(selection.upgrades.len());
        let menu = widgets::popup_menu(
            ctx,
            Id::new("sb_sandbox_unit_upgrades_menu"),
            anchor,
            MenuSide::Above,
            Align::Center,
            width + EDGES,
            |ui| unit_upgrade_grid(ui, &selection.upgrades, tiles, asked),
        );
        if menu.clicked_outside {
            self.menu = None;
        }
        menu.rect
    }

    /// Whom the units selected can be given to: everyone but `owner`, whose they are. Returns
    /// where the menu is.
    fn give_menu(
        &mut self,
        ctx: &Context,
        view: &SandboxView,
        owner: u8,
        anchor: Rect,
        asked: &mut Vec<SandboxCommand>,
    ) -> Rect {
        const GAP: f32 = 10.0;
        /// The room the menu's own edge takes on both sides.
        const EDGES: f32 = 24.0;
        let you = view.you().filter(|player| player.id != owner);
        let others: Vec<&PlayerView> = view.enemies().filter(|x| x.id != owner).collect();
        let neutral = owner != NEUTRAL_PLAYER;
        let spec = text::body(13.0, BodyWeight::Medium);
        let you_label = tr!("sandbox.you", "You");
        let neutral_label = tr!("sandbox.ownerNeutral", "Neutral");
        let word = |label: &str| spec.layout(ctx, spec.job(label)).size().x + 24.0;
        let mut widths = vec![SQUARE; others.len()];
        widths.extend(you.map(|_| word(&you_label)));
        widths.extend(neutral.then(|| word(&neutral_label)));
        let width = widths.iter().sum::<f32>() + GAP * (widths.len().max(1) - 1) as f32 + EDGES;
        let menu = widgets::popup_menu(
            ctx,
            Id::new("sb_sandbox_give_menu"),
            anchor,
            MenuSide::Above,
            Align::Center,
            width,
            |ui| {
                let mut picked = None;
                row(ui, SQUARES_HEIGHT.max(ROW) + 8.0, |ui| {
                    ui.spacing_mut().item_spacing.x = GAP;
                    let spare = ui.available_width() - (width - EDGES);
                    ui.add_space((spare * 0.5 - GAP).max(0.0));
                    ui.allocate_exact_size(vec2(0.0, SQUARE), Sense::hover());
                    if let Some(you) = you {
                        let id = strip_id(StripControl::GiveToYou);
                        let wide = word(&you_label);
                        if text_button(ui, id, &spec, &you_label, wide, None).clicked() {
                            picked = Some(you.id);
                        }
                    }
                    for player in others {
                        if square(ui, GIVE_SQUARES, Square::Player(player), false).clicked() {
                            picked = Some(player.id);
                        }
                    }
                    if neutral {
                        let id = strip_id(StripControl::GiveToNeutral);
                        let wide = word(&neutral_label);
                        if text_button(ui, id, &spec, &neutral_label, wide, None).clicked() {
                            picked = Some(NEUTRAL_PLAYER);
                        }
                    }
                });
                picked
            },
        );
        if let Some(to) = menu.inner {
            asked.push(SandboxCommand::GiveSelection { to });
        }
        if menu.inner.is_some() || menu.clicked_outside {
            self.menu = None;
        }
        menu.rect
    }
}

/// The room the strip has on a screen: between the palette, which ends at `palette`, and the edge
/// of the screen or of the cheats, which start at `cheats`.
pub(super) fn strip_room(screen: Rect, palette: f32, cheats: Option<f32>) -> (f32, f32) {
    let left = palette + ITEM_GAP;
    let right = cheats.map_or(screen.right() - EDGE_GAP, |x| x - ITEM_GAP);
    (left, right)
}

/// The sliders of what the units selected have.
fn strip_sliders(
    ui: &mut Ui,
    selection: &SelectionView,
    width: f32,
    asked: &mut Vec<SandboxCommand>,
) {
    // In the order the console lists them.
    let hit_points = (selection.hit_points, selection.max_hit_points);
    let pools = [
        selection.shields.map(|shields| {
            let label = tr!("sandbox.shields", "Shields");
            (StripControl::Shields, label, shields, BLUE80)
        }),
        (selection.max_hit_points > 0).then(|| {
            let label = tr!("sandbox.health", "Health");
            (
                StripControl::Health,
                label,
                hit_points,
                theme::TEXT_POSITIVE,
            )
        }),
        selection.energy.map(|energy| {
            let label = tr!("sandbox.energy", "Energy");
            (StripControl::Energy, label, energy, ENERGY)
        }),
    ];
    let single = selection.count == 1;
    for (control, label, (left, most), color) in pools.into_iter().flatten() {
        let most = most.max(1) as f32;
        // A unit is left with a hit point at the least.
        let least = match control {
            StripControl::Health => 1.0,
            _ => 0.0,
        };
        let spec = SliderSpec {
            id: strip_id(control),
            label: &label,
            share: left as f32 / most,
            // Of one unit its own points, of several the share of their most they are all set to.
            value: move |share: f32| match single {
                true => thousands((most * share).round().max(least) as u32),
                false => format!("{}%", percent(share.max(least / most))),
            },
            color,
            width,
        };
        let Some(share) = spec.show(ui) else {
            continue;
        };
        let percent = percent(share);
        asked.push(match control {
            StripControl::Shields => SandboxCommand::SetSelectionShields(percent),
            StripControl::Energy => SandboxCommand::SetSelectionEnergy(percent),
            _ => SandboxCommand::SetSelectionHealth(percent),
        });
    }
    if let Some(amount) = selection.resources {
        let label = tr!("sandbox.resourcesLeft", "Resources left");
        let shown = (amount as f32 / MOST_RESOURCES as f32).min(1.0);
        let spec = SliderSpec {
            id: strip_id(StripControl::Resources),
            label: &label,
            share: shown,
            // Where it stands it says exactly what is left, which mining leaves between two steps.
            value: move |share| match share == shown {
                true => thousands(amount),
                false => thousands(resources_at(share)),
            },
            color: RESOURCES,
            width,
        };
        if let Some(share) = spec.show(ui) {
            let amount = resources_at(share) as u16;
            asked.push(SandboxCommand::SetSelectionResources(amount));
        }
    }
}

fn percent(share: f32) -> u8 {
    (share.clamp(0.0, 1.0) * 100.0).round() as u8
}

/// What a mineral field or geyser holds with its slider at `share`: whole steps of it, and never
/// nothing, since the game takes an empty mineral field off the map.
fn resources_at(share: f32) -> u32 {
    let steps = (share * (MOST_RESOURCES / RESOURCES_STEP) as f32).round() as u32;
    steps.max(1) * RESOURCES_STEP
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn a_resource_slider_goes_by_whole_steps_and_never_to_nothing() {
        assert_eq!(resources_at(0.0), 50);
        assert_eq!(resources_at(0.3), 1500);
        assert_eq!(resources_at(0.3031), 1500);
        assert_eq!(resources_at(1.0), 5000);
    }
}
