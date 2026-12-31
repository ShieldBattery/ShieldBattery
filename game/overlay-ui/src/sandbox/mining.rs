//! What workers bring in, written over the map: on each mineral field and gas building what it gives
//! a minute, and over each town hall what the base gets in all.

use std::sync::Arc;

use egui::{Context, Galley, Id, LayerId, Order, Painter, Pos2, Rect, Vec2, pos2, vec2};

use super::map::map_field;
use super::{MiningView, SandboxView};
use crate::colors::BLUE10;
use crate::kit::text::{self, BodyWeight, TextSpec};
use crate::kit::theme;
use crate::kit::widgets::{self, ResourceGlyph};
use crate::tr;

/// The room between a town hall and what its base gets.
const ABOVE_BASE: f32 = 6.0;

/// The room between the parts of a label.
const GAP: f32 = 5.0;

/// The room between two amounts in one label.
const AMOUNT_GAP: f32 = 12.0;

/// How a label is set: how big its numbers are, its icons and the room around both.
struct Look {
    number: TextSpec,
    icon: f32,
    pad: Vec2,
}

impl Look {
    fn of_field() -> Look {
        Look {
            number: text::numeral_strong(16.0),
            icon: 14.0,
            pad: vec2(6.0, 1.0),
        }
    }

    fn of_base() -> Look {
        Look {
            number: text::numeral_strong(20.0),
            icon: 18.0,
            pad: vec2(9.0, 3.0),
        }
    }
}

/// A part of a label, from left to right.
enum Part {
    Icon(ResourceGlyph),
    Number(u32),
    Note(String),
    Space(f32),
}

/// A part of a label, ready to paint.
enum Laid {
    Icon(ResourceGlyph),
    Text(Arc<Galley>),
    Space,
}

/// Writes `mining` over the map. It takes no input, and stays off the console.
pub(super) fn draw(ctx: &Context, view: &SandboxView, mining: &MiningView) {
    let screen = ctx.viewport_rect();
    let layer = LayerId::new(Order::Background, Id::new("sb_sandbox_mining"));
    let painter = ctx.layer_painter(layer).with_clip_rect(map_field(ctx));
    let on_screen = |[left, top, right, bottom]: [i32; 4]| {
        Rect::from_min_max(
            view.map_window.to_screen(screen, (left, top)),
            view.map_window.to_screen(screen, (right, bottom)),
        )
    };
    let look = Look::of_field();
    for field in &mining.fields {
        let mut parts = Vec::new();
        if field.is_gas {
            parts.push(Part::Icon(ResourceGlyph::Gas));
        }
        parts.push(Part::Number(field.per_minute));
        label(&painter, &look, &parts, |size| {
            on_screen(field.area).center() - size * 0.5
        });
    }
    let look = Look::of_base();
    for base in &mining.bases {
        let mut parts = Vec::new();
        for (glyph, per_minute) in [
            (ResourceGlyph::Minerals, base.minerals),
            (ResourceGlyph::Gas, base.gas),
        ] {
            if let Some(per_minute) = per_minute {
                if !parts.is_empty() {
                    parts.push(Part::Space(AMOUNT_GAP - 2.0 * GAP));
                }
                parts.extend([Part::Icon(glyph), Part::Number(per_minute)]);
            }
        }
        parts.push(Part::Note(tr!("sandbox.perMinute", "per min")));
        label(&painter, &look, &parts, |size| {
            let top = on_screen(base.area).center_top();
            pos2(top.x - size.x * 0.5, top.y - size.y - ABOVE_BASE)
        });
    }
}

/// Paints a label of `parts` where `place` says one of its size goes.
fn label(painter: &Painter, look: &Look, parts: &[Part], place: impl FnOnce(Vec2) -> Pos2) {
    let ctx = painter.ctx();
    let note = text::body(12.5, BodyWeight::Medium).with_color(theme::TEXT_SECONDARY);
    let set = |spec: &TextSpec, words: &str| spec.layout(ctx, spec.job(words));
    let written = |spec: &TextSpec, words: &str| {
        let galley = set(spec, words);
        let width = galley.size().x;
        (Laid::Text(galley), width)
    };
    let laid: Vec<_> = parts
        .iter()
        .map(|part| match part {
            Part::Icon(glyph) => (Laid::Icon(*glyph), look.icon),
            Part::Space(width) => (Laid::Space, *width),
            Part::Number(number) => written(&look.number, &number.to_string()),
            Part::Note(words) => written(&note, words),
        })
        .collect();
    let gaps = GAP * laid.len().saturating_sub(1) as f32;
    let width = laid.iter().map(|&(_, width)| width).sum::<f32>() + gaps;
    // As tall whatever it holds, so that every label of a kind is.
    let height = set(&look.number, "0").size().y.max(look.icon);
    let size = vec2(width, height) + look.pad * 2.0;
    let plate = Rect::from_min_size(place(size), size);
    painter.rect_filled(
        plate,
        theme::radius(theme::RADIUS_CHIP),
        theme::alpha(BLUE10, 0.86),
    );
    let mut x = plate.left() + look.pad.x;
    let y = plate.center().y;
    for (part, width) in laid {
        match part {
            Laid::Text(galley) => {
                let at = pos2(x, y - galley.size().y * 0.5);
                text::paint(painter, at, galley);
            }
            Laid::Space => (),
            Laid::Icon(glyph) => {
                let rect = Rect::from_center_size(pos2(x + width * 0.5, y), Vec2::splat(width));
                widgets::paint_resource_glyph(painter, rect, glyph, 1.0);
            }
        }
        x += width + GAP;
    }
}
