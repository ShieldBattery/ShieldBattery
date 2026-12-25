//! The strip over the console that changes the units selected, while the unit palette is out: their
//! health and energy, what minerals and gas hold, copying them, giving them to another player, and
//! removing them. What is selected is on the game's own console right under it, so it doesn't say.

use egui::{Align, Area, Color32, Context, Id, Order, Rect, Sense, Ui, Vec2, pos2, vec2};

use super::bar::Menu;
use super::controls::{
    ChipSpec, DIVIDER_WIDTH, ROW, SliderSpec, docked_frame, text_button, upright_divider,
};
use super::icons::Icon;
use super::sides::{SQUARE, SQUARES_HEIGHT, Square, square};
use super::{
    EDGE_GAP, Hand, ITEM_GAP, NEUTRAL_PLAYER, PlayerView, SandboxCommand, SandboxUi, SandboxView,
    SelectionView, hint, row, thousands,
};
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

/// The most that can be left in a mineral field or geyser, by the slider, and its step.
const MOST_RESOURCES: u32 = 5000;
const RESOURCES_STEP: u32 = 50;

const ENERGY: Color32 = Color32::from_rgb(177, 140, 255);
const RESOURCES: Color32 = Color32::from_rgb(110, 190, 255);

/// The strip's controls.
#[derive(Copy, Clone, PartialEq, Eq, Hash, Debug)]
pub(super) enum StripControl {
    Health,
    Energy,
    Resources,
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
    width: f32,
}

/// The names of the strip's buttons.
struct Names {
    copy: String,
    give: String,
    remove: String,
}

impl Names {
    fn new() -> Names {
        Names {
            copy: tr!("sandbox.copy", "Copy"),
            give: tr!("sandbox.giveTo", "Give to"),
            remove: tr!("sandbox.remove", "Remove"),
        }
    }
}

/// The roomiest way to fit `sliders` sliders and the buttons in `room`: the sliders shorten first,
/// then the names of the buttons go, then the keycap, and last the sliders shorten once more.
fn fit(ctx: &Context, names: &Names, sliders: usize, can_give: bool, room: f32) -> Fit {
    let count = sliders as f32;
    let width = |slider: f32, named: bool, key: bool| {
        let mut buttons = vec![
            bare(Icon::Copy).label(named.then_some(&*names.copy)),
            bare(Icon::Delete)
                .label(named.then_some(&*names.remove))
                .key(key.then_some(REMOVE_KEY)),
        ];
        if can_give {
            let give = bare(Icon::Give).label(named.then_some(&*names.give));
            buttons.push(give.chevron());
        }
        let chips: f32 = buttons.iter().map(|x| x.width(ctx) + ITEM_GAP).sum();
        count * (slider + SLIDER_GAP) + DIVIDER_WIDTH + chips
    };
    let ways = [
        (SLIDER, true, true),
        (SHORT_SLIDER, true, true),
        (SHORT_SLIDER, false, true),
        (SHORT_SLIDER, false, false),
        (SHORTEST_SLIDER, false, false),
    ];
    let fits = ways.map(|(slider, names, key)| Fit {
        slider,
        names,
        key,
        width: width(slider, names, key),
    });
    let roomiest = fits.into_iter().find(|fit| fit.width <= room);
    roomiest.unwrap_or(fits[ways.len() - 1])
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
        let height = theme::HIT_PANEL + PAD.y * 2.0;
        let middle = screen.center().x - LEFT_OF_MIDDLE * scale;
        let room = right - left - PAD.x * 2.0;
        let sliders = usize::from(selection.max_hit_points > 0)
            + usize::from(selection.energy.is_some())
            + usize::from(selection.resources.is_some());
        let can_give = view.can_give && selection.resources.is_none();
        let names = Names::new();
        let fit = fit(ctx, &names, sliders, can_give, room);
        let width = fit.width + PAD.x * 2.0;
        let x = (middle - width * 0.5).clamp(left, (right - width).max(left));
        let mut give = None;
        let rect = Area::new(Id::new("sb_sandbox_strip"))
            .order(Order::Middle)
            .constrain(false)
            .fixed_pos(pos2(x, bottom - height))
            .show(ctx, |ui| {
                docked_frame(ui, PAD, theme::TIER0_STROKE, |ui| {
                    ui.set_width(fit.width);
                    row(ui, theme::HIT_PANEL, |ui| {
                        ui.spacing_mut().item_spacing.x = SLIDER_GAP;
                        strip_sliders(ui, selection, fit.slider, asked);
                        ui.spacing_mut().item_spacing.x = ITEM_GAP;
                        upright_divider(ui);
                        give = self.strip_buttons(ui, view, selection, &names, fit, asked);
                    });
                })
            })
            .inner;
        let mut rects = vec![rect];
        match give {
            Some(anchor) if self.menu == Some(Menu::GiveTo) => {
                rects.push(self.give_menu(ctx, view, selection.owner, anchor, asked));
            }
            _ if self.menu == Some(Menu::GiveTo) => self.menu = None,
            _ => (),
        }
        rects
    }

    /// Copy, Give to and Remove. Returns where Give to is, if there is one.
    fn strip_buttons(
        &mut self,
        ui: &mut Ui,
        view: &SandboxView,
        selection: &SelectionView,
        names: &Names,
        fit: Fit,
        asked: &mut Vec<SandboxCommand>,
    ) -> Option<Rect> {
        fn named(name: &str, fit: Fit) -> Option<&str> {
            fit.names.then_some(name)
        }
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
            let open = self.menu == Some(Menu::GiveTo);
            let give = ChipSpec::new(strip_id(StripControl::Give), Icon::Give)
                .label(named(&names.give, fit))
                .chevron()
                .lit(open)
                .show(ui);
            if !open {
                let note = tr!(
                    "sandbox.giveToNote",
                    "Changes who the selected units belong to."
                );
                hint(ui, &give, &names.give, Some(&note), &[]);
            }
            if give.clicked() {
                self.menu = (!open).then_some(Menu::GiveTo);
            }
            give.rect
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
        give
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
    let single = selection.count == 1;
    // Of one unit its own points, of several the share of their most they are all set to.
    let value = move |most: u32| {
        move |share: f32| match single {
            true => thousands((most as f32 * share).round() as u32),
            false => format!("{}%", percent(share)),
        }
    };
    if selection.max_hit_points > 0 {
        let label = tr!("sandbox.health", "Health");
        let most = selection.max_hit_points;
        let spec = SliderSpec {
            id: strip_id(StripControl::Health),
            label: &label,
            share: selection.hit_points as f32 / most as f32,
            value: move |share| value(most)(share.max(1.0 / most as f32)),
            color: theme::TEXT_POSITIVE,
            width,
        };
        if let Some(share) = spec.show(ui) {
            asked.push(SandboxCommand::SetSelectionHealth(percent(share)));
        }
    }
    if let Some((energy, most)) = selection.energy {
        let label = tr!("sandbox.energy", "Energy");
        let spec = SliderSpec {
            id: strip_id(StripControl::Energy),
            label: &label,
            share: energy as f32 / most.max(1) as f32,
            value: value(most),
            color: ENERGY,
            width,
        };
        if let Some(share) = spec.show(ui) {
            asked.push(SandboxCommand::SetSelectionEnergy(percent(share)));
        }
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
