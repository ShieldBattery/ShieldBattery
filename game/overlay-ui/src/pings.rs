//! Map pings: the radial wheel a player picks one from, and the pins that mark where one landed.
//!
//! A player holds Alt and drags with the right button from a place on the map (or the minimap):
//! the wheel opens under the pointer once the drag has gone [`OPEN_DISTANCE`], and letting go
//! towards one of its four sides sends that ping. Letting go inside [`CANCEL_RADIUS`] sends
//! nothing, and a click that never opened the wheel sends [`PingKind::Attention`].
//!
//! Everything here works in the overlay's points. The host decides which presses may start a
//! gesture, turns the place pressed into a place on the map, and sends and receives the pings; this
//! module only reads the gesture and paints.

use std::f32::consts::FRAC_1_SQRT_2;

use egui::{Color32, Painter, Pos2, Rect, Shape, Stroke, Vec2, pos2, vec2};

/// What a ping says.
#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
pub enum PingKind {
    /// "Look here": a click that never opened the wheel.
    Attention,
    /// "Attack here", up on the wheel.
    Attack,
    /// "I'm on my way", right on the wheel.
    Move,
    /// "Help me here", down on the wheel.
    Help,
    /// "Don't go here", left on the wheel.
    Warning,
}

impl PingKind {
    pub const ALL: [PingKind; 5] = [
        PingKind::Attention,
        PingKind::Attack,
        PingKind::Move,
        PingKind::Help,
        PingKind::Warning,
    ];

    /// The four the wheel offers, in the order their wedges go round from the top.
    pub const WHEEL: [PingKind; 4] = [
        PingKind::Attack,
        PingKind::Move,
        PingKind::Help,
        PingKind::Warning,
    ];

    /// The name a ping is sent under. Stable: it is what other clients and saved replays read.
    pub fn name(self) -> &'static str {
        match self {
            PingKind::Attention => "attention",
            PingKind::Attack => "attack",
            PingKind::Move => "move",
            PingKind::Help => "help",
            PingKind::Warning => "warning",
        }
    }

    pub fn from_name(name: &str) -> Option<PingKind> {
        PingKind::ALL.into_iter().find(|kind| kind.name() == name)
    }

    /// What the ping is called in chat, in the player's language.
    pub fn label(self) -> String {
        match self {
            PingKind::Attention => crate::tr!("pings.attention", "Attention"),
            PingKind::Attack => crate::tr!("pings.attack", "Attack"),
            PingKind::Move => crate::tr!("pings.move", "Move"),
            PingKind::Help => crate::tr!("pings.help", "Help"),
            PingKind::Warning => crate::tr!("pings.warning", "Warning"),
        }
    }

    /// The color the ping's icon, and its wedge on the wheel, are drawn in. The pin around the icon
    /// wears the color of the player who sent it instead.
    pub fn color(self) -> Color32 {
        match self {
            PingKind::Attention => Color32::from_rgb(0xF1, 0xEF, 0xE8),
            PingKind::Attack => Color32::from_rgb(0xE2, 0x4B, 0x4A),
            PingKind::Move => Color32::from_rgb(0x5D, 0xCA, 0xA5),
            PingKind::Help => Color32::from_rgb(0x37, 0x8A, 0xDD),
            PingKind::Warning => Color32::from_rgb(0xEF, 0x9F, 0x27),
        }
    }

    /// Which way from the wheel's middle this ping sits, as a unit vector in screen space (y down).
    /// `None` for [`PingKind::Attention`], which is not on the wheel.
    fn direction(self) -> Option<Vec2> {
        match self {
            PingKind::Attention => None,
            PingKind::Attack => Some(vec2(0.0, -1.0)),
            PingKind::Move => Some(vec2(1.0, 0.0)),
            PingKind::Help => Some(vec2(0.0, 1.0)),
            PingKind::Warning => Some(vec2(-1.0, 0.0)),
        }
    }
}

/// How far the pointer has to move from where the button went down before the wheel opens. Short
/// of it, letting go is a click, which sends [`PingKind::Attention`].
pub const OPEN_DISTANCE: f32 = 14.0;

/// Letting go within this distance of the wheel's middle sends nothing.
pub const CANCEL_RADIUS: f32 = 20.0;

/// The wheel's radius.
pub const WHEEL_RADIUS: f32 = 100.0;

/// How long a pin stays on the map, in seconds of game time.
pub const PIN_SECONDS: f32 = 4.0;

/// How long a pin takes to drop into place, and to fade at the end of its time.
const PIN_DROP_SECONDS: f32 = 0.16;
const PIN_FADE_SECONDS: f32 = 0.45;

/// The dark fill behind the icons on the wheel and on pins.
const DISC_FILL: Color32 = Color32::from_rgb(0x1C, 0x1B, 0x17);

/// One right-button drag with Alt held, from the press to the release.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct WheelGesture {
    origin: Pos2,
    cursor: Pos2,
    open: bool,
}

impl WheelGesture {
    pub fn new(origin: Pos2) -> WheelGesture {
        WheelGesture {
            origin,
            cursor: origin,
            open: false,
        }
    }

    /// Where the button went down, which is where the ping lands whichever one is picked.
    pub fn origin(&self) -> Pos2 {
        self.origin
    }

    pub fn moved(&mut self, cursor: Pos2) {
        self.cursor = cursor;
        if (cursor - self.origin).length() > OPEN_DISTANCE {
            self.open = true;
        }
    }

    /// Whether the wheel is on screen. Once open it stays open until the button comes up, even with
    /// the pointer brought back to where it started: that is how a player takes a ping back.
    pub fn is_open(&self) -> bool {
        self.open
    }

    /// The ping the pointer is on, while the wheel is open.
    pub fn aimed(&self) -> Option<PingKind> {
        if !self.open {
            return None;
        }
        aimed_at(self.cursor - self.origin)
    }

    /// The ping sent by letting go now, if any.
    pub fn finish(&self) -> Option<PingKind> {
        match self.open {
            true => self.aimed(),
            false => Some(PingKind::Attention),
        }
    }
}

/// The wedge `delta` from the wheel's middle points into: each takes the quarter of the circle
/// centered on its side, and the middle takes nothing.
fn aimed_at(delta: Vec2) -> Option<PingKind> {
    if delta.length() < CANCEL_RADIUS {
        return None;
    }
    Some(if delta.x.abs() > delta.y.abs() {
        if delta.x > 0.0 {
            PingKind::Move
        } else {
            PingKind::Warning
        }
    } else if delta.y > 0.0 {
        PingKind::Help
    } else {
        PingKind::Attack
    })
}

/// Paints the open wheel for `gesture`, centered on the gesture's origin, or as near it as keeps
/// the whole wheel on `screen`. Paints nothing for a wheel that has not opened.
pub fn paint_wheel(painter: &Painter, gesture: &WheelGesture, screen: Rect) {
    if !gesture.open {
        return;
    }
    let center = keep_on_screen(gesture.origin, screen);
    let aimed = gesture.aimed();
    painter.circle_filled(center, WHEEL_RADIUS, Color32::from_black_alpha(115));
    for kind in PingKind::WHEEL {
        if aimed == Some(kind) {
            painter.add(wedge(center, kind, kind.color().gamma_multiply(0.25)));
        }
    }
    let divider = Stroke::new(1.5, Color32::from_white_alpha(56));
    let inner = CANCEL_RADIUS * FRAC_1_SQRT_2 * 1.06;
    let outer = WHEEL_RADIUS * FRAC_1_SQRT_2;
    for (x, y) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)] {
        let diagonal = vec2(x, y);
        painter.line_segment(
            [center + diagonal * inner, center + diagonal * outer],
            divider,
        );
    }
    let delta = gesture.cursor - gesture.origin;
    let reach = delta.length().min(WHEEL_RADIUS - 8.0);
    if reach > 0.0 {
        let tip = center + delta / delta.length() * reach;
        painter.extend(Shape::dashed_line(
            &[center, tip],
            Stroke::new(1.5, Color32::from_white_alpha(128)),
            3.0,
            3.0,
        ));
    }
    let middle_fill = match aimed {
        Some(_) => DISC_FILL,
        None => Color32::from_rgb(0x3A, 0x24, 0x22),
    };
    painter.circle(
        center,
        CANCEL_RADIUS,
        middle_fill,
        Stroke::new(1.5, Color32::from_white_alpha(102)),
    );
    let cross = Stroke::new(2.0, Color32::from_rgb(0xB4, 0xB2, 0xA9));
    painter.line_segment([center + vec2(-5.0, -5.0), center + vec2(5.0, 5.0)], cross);
    painter.line_segment([center + vec2(5.0, -5.0), center + vec2(-5.0, 5.0)], cross);
    for kind in PingKind::WHEEL {
        let Some(direction) = kind.direction() else {
            continue;
        };
        let opacity = if aimed == Some(kind) { 1.0 } else { 0.55 };
        let icon_center = center + direction * 64.0;
        paint_icon(
            painter,
            kind,
            Rect::from_center_size(icon_center, Vec2::splat(28.0)),
            opacity,
        );
    }
}

/// Where to draw a wheel whose gesture began at `origin` so none of it is off `screen`.
fn keep_on_screen(origin: Pos2, screen: Rect) -> Pos2 {
    let room = screen.shrink(WHEEL_RADIUS);
    if room.width() < 0.0 || room.height() < 0.0 {
        return origin;
    }
    room.clamp(origin)
}

/// The quarter of the wheel `kind` takes, as a filled fan.
fn wedge(center: Pos2, kind: PingKind, fill: Color32) -> Shape {
    let direction = kind.direction().unwrap_or(Vec2::ZERO);
    let middle = direction.y.atan2(direction.x);
    const STEPS: usize = 16;
    let mut points = Vec::with_capacity(STEPS + 2);
    points.push(center);
    for step in 0..=STEPS {
        let angle = middle - std::f32::consts::FRAC_PI_4
            + std::f32::consts::FRAC_PI_2 * step as f32 / STEPS as f32;
        points.push(center + vec2(angle.cos(), angle.sin()) * WHEEL_RADIUS);
    }
    Shape::convex_polygon(points, fill, Stroke::NONE)
}

/// A ping as it stands on the map, for painting.
#[derive(Copy, Clone, Debug, PartialEq)]
pub struct Pin {
    pub kind: PingKind,
    /// The color of the player who sent it, which its disc's edge, stem and ground ring wear.
    pub player_color: Color32,
    /// How long it has been up, in seconds of game time.
    pub age: f32,
}

impl Pin {
    /// Whether the pin is still on the map.
    pub fn is_up(&self) -> bool {
        (0.0..PIN_SECONDS).contains(&self.age)
    }

    /// How much of the pin shows: fading in as it drops and out at the end of its time.
    fn opacity(&self) -> f32 {
        let entering = (self.age / PIN_DROP_SECONDS).clamp(0.0, 1.0);
        let leaving = ((PIN_SECONDS - self.age) / PIN_FADE_SECONDS).clamp(0.0, 1.0);
        entering.min(leaving)
    }

    /// How far above its place the pin still is while it drops in.
    fn drop_offset(&self) -> f32 {
        let entering = (self.age / PIN_DROP_SECONDS).clamp(0.0, 1.0);
        let eased = 1.0 - (1.0 - entering).powi(3);
        (1.0 - eased) * 14.0
    }
}

/// The rect a pin standing on `ground` covers, for placing it on screen.
pub fn pin_bounds(ground: Pos2) -> Rect {
    Rect::from_min_max(ground + vec2(-21.0, -87.0), ground + vec2(21.0, 6.0))
}

/// Paints `pin` standing on `ground`: a ring on the ground, a stem up from it, and the ping's icon
/// on a dark disc at the top of the stem.
pub fn paint_pin(painter: &Painter, ground: Pos2, pin: &Pin) {
    if !pin.is_up() {
        return;
    }
    let opacity = pin.opacity();
    let edge = pin.player_color.gamma_multiply(opacity);
    painter.add(Shape::ellipse_stroke(
        ground,
        vec2(15.0, 5.0),
        Stroke::new(2.0, edge),
    ));
    let top = ground - vec2(0.0, pin.drop_offset());
    let stem = Stroke::new(2.0, edge);
    painter.line_segment([top - vec2(0.0, 4.0), top - vec2(0.0, 46.0)], stem);
    let head = top - vec2(0.0, 66.0);
    painter.circle(
        head,
        20.0,
        DISC_FILL.gamma_multiply(opacity),
        Stroke::new(2.0, edge),
    );
    paint_icon(
        painter,
        pin.kind,
        Rect::from_center_size(head, Vec2::splat(24.0)),
        opacity,
    );
}

/// Paints `pin`'s mark on the minimap at `at`: the ping's icon on a small dark disc edged in the
/// sender's color, with rings in that color spreading out from it so a ping out of view is still
/// seen.
pub fn paint_minimap_pin(painter: &Painter, at: Pos2, pin: &Pin) {
    if !pin.is_up() {
        return;
    }
    const DISC_RADIUS: f32 = 11.25;
    const SPREAD_SECONDS: f32 = 1.0;
    let opacity = pin.opacity();
    for offset in [0.0, 0.5] {
        let phase = ((pin.age + offset) % SPREAD_SECONDS) / SPREAD_SECONDS;
        let radius = DISC_RADIUS + phase * 15.0;
        let fade = (1.0 - phase) * opacity;
        painter.circle_stroke(
            at,
            radius,
            Stroke::new(2.25, pin.player_color.gamma_multiply(fade)),
        );
    }
    painter.circle(
        at,
        DISC_RADIUS,
        DISC_FILL.gamma_multiply(opacity),
        Stroke::new(2.25, pin.player_color.gamma_multiply(opacity)),
    );
    paint_icon(
        painter,
        pin.kind,
        Rect::from_center_size(at, Vec2::splat(16.5)),
        opacity,
    );
}

/// Paints `kind`'s icon to fill `rect`. The icons are drawn on a 24-unit grid, stroked rather than
/// filled.
pub fn paint_icon(painter: &Painter, kind: PingKind, rect: Rect, opacity: f32) {
    let scale = rect.width() / 24.0;
    let at = |x: f32, y: f32| rect.min + vec2(x, y) * scale;
    let color = kind.color().gamma_multiply(opacity);
    let stroke = Stroke::new(2.0 * scale, color);
    match kind {
        PingKind::Attack => {
            // A sword, its point to the top right.
            let blade = vec![
                at(20.0, 4.0),
                at(20.0, 9.0),
                at(11.0, 16.0),
                at(7.0, 20.0),
                at(4.0, 17.0),
                at(8.0, 13.0),
                at(15.0, 4.0),
            ];
            painter.add(Shape::closed_line(blade, stroke));
            painter.line_segment([at(6.5, 11.5), at(12.5, 17.5)], stroke);
        }
        PingKind::Move => {
            // An arrow pointing down into a ring.
            painter.add(Shape::ellipse_stroke(
                at(12.0, 18.5),
                vec2(8.0, 3.0) * scale,
                stroke,
            ));
            painter.line_segment([at(12.0, 3.0), at(12.0, 17.0)], stroke);
            painter.add(Shape::line(
                vec![at(7.5, 12.5), at(12.0, 17.0), at(16.5, 12.5)],
                stroke,
            ));
        }
        PingKind::Help => {
            // A shield.
            let mut outline = vec![at(12.0, 3.0), at(19.5, 6.0), at(19.5, 11.5)];
            cubic(
                &mut outline,
                [(19.5, 11.5), (19.5, 16.0), (16.3, 19.5), (12.0, 21.0)],
                at,
            );
            cubic(
                &mut outline,
                [(12.0, 21.0), (7.7, 19.5), (4.5, 16.0), (4.5, 11.5)],
                at,
            );
            outline.push(at(4.5, 6.0));
            painter.add(Shape::closed_line(outline, stroke));
        }
        PingKind::Warning => {
            // A warning triangle with an exclamation mark in it.
            painter.add(Shape::closed_line(
                vec![at(12.0, 3.5), at(21.5, 20.0), at(2.5, 20.0)],
                stroke,
            ));
            painter.line_segment([at(12.0, 9.5), at(12.0, 13.5)], stroke);
            painter.circle_filled(at(12.0, 16.85), 1.1 * scale, color);
        }
        PingKind::Attention => {
            // An exclamation mark.
            let bold = Stroke::new(2.6 * scale, color);
            painter.line_segment([at(12.0, 4.0), at(12.0, 14.0)], bold);
            painter.circle_filled(at(12.0, 19.25), 1.4 * scale, color);
        }
    }
}

/// Appends the points of a cubic Bézier curve, past its first, to `points`.
fn cubic(points: &mut Vec<Pos2>, curve: [(f32, f32); 4], at: impl Fn(f32, f32) -> Pos2) {
    let [p0, p1, p2, p3] = curve.map(|(x, y)| at(x, y));
    const STEPS: usize = 8;
    for step in 1..=STEPS {
        let t = step as f32 / STEPS as f32;
        let u = 1.0 - t;
        let point = p0.to_vec2() * (u * u * u)
            + p1.to_vec2() * (3.0 * u * u * t)
            + p2.to_vec2() * (3.0 * u * t * t)
            + p3.to_vec2() * (t * t * t);
        points.push(pos2(point.x, point.y));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gesture_to(delta: Vec2) -> WheelGesture {
        let origin = pos2(400.0, 300.0);
        let mut gesture = WheelGesture::new(origin);
        gesture.moved(origin + delta);
        gesture
    }

    #[test]
    fn a_click_that_never_opens_the_wheel_is_attention() {
        let gesture = gesture_to(vec2(OPEN_DISTANCE - 1.0, 0.0));
        assert!(!gesture.is_open());
        assert_eq!(gesture.finish(), Some(PingKind::Attention));
    }

    #[test]
    fn each_side_of_the_wheel_is_its_ping() {
        assert_eq!(
            gesture_to(vec2(0.0, -40.0)).finish(),
            Some(PingKind::Attack)
        );
        assert_eq!(gesture_to(vec2(40.0, 0.0)).finish(), Some(PingKind::Move));
        assert_eq!(gesture_to(vec2(0.0, 40.0)).finish(), Some(PingKind::Help));
        assert_eq!(
            gesture_to(vec2(-40.0, 0.0)).finish(),
            Some(PingKind::Warning)
        );
    }

    #[test]
    fn a_wedge_takes_the_quarter_centered_on_its_side() {
        assert_eq!(gesture_to(vec2(30.0, -29.0)).finish(), Some(PingKind::Move));
        assert_eq!(
            gesture_to(vec2(29.0, -30.0)).finish(),
            Some(PingKind::Attack)
        );
    }

    #[test]
    fn letting_go_back_in_the_middle_sends_nothing() {
        let mut gesture = gesture_to(vec2(0.0, -40.0));
        gesture.moved(gesture.origin() + vec2(3.0, 2.0));
        assert!(gesture.is_open());
        assert_eq!(gesture.aimed(), None);
        assert_eq!(gesture.finish(), None);
    }

    #[test]
    fn ping_names_read_back_as_the_same_ping() {
        for kind in PingKind::ALL {
            assert_eq!(PingKind::from_name(kind.name()), Some(kind));
        }
        assert_eq!(PingKind::from_name("retreat"), None);
    }

    #[test]
    fn a_wheel_by_the_screen_edge_is_drawn_whole() {
        let screen = Rect::from_min_size(Pos2::ZERO, vec2(1920.0, 1080.0));
        assert_eq!(
            keep_on_screen(pos2(30.0, 1060.0), screen),
            pos2(100.0, 980.0)
        );
        assert_eq!(
            keep_on_screen(pos2(500.0, 500.0), screen),
            pos2(500.0, 500.0)
        );
    }

    #[test]
    fn a_pin_comes_down_and_goes() {
        let pin = |age| Pin {
            kind: PingKind::Attack,
            player_color: Color32::RED,
            age,
        };
        assert!(pin(0.0).is_up());
        assert!(!pin(PIN_SECONDS).is_up());
        assert!(!pin(-0.1).is_up());
        assert_eq!(pin(1.0).opacity(), 1.0);
        assert_eq!(pin(1.0).drop_offset(), 0.0);
        assert!(pin(PIN_SECONDS - 0.1).opacity() < 1.0);
    }
}
