//! The selection panel: what the watcher has selected, laid out the way the game's own console lays
//! out the middle of itself.
//!
//! An observer who hides the console loses the one thing on it they still use, which is the
//! selection. This panel is that part of the console alone, at the kit's ambient tier and about the
//! console's own footprint, with every number where a watcher's eye already goes for it.
//!
//! A unit is drawn as the game's own icon where the host has the atlas and as its short code where
//! it has not. The tint the console puts on a wireframe goes on the tile's outline and on the bar
//! under each small tile: green, yellow and red as the unit's health falls through two thirds and a
//! third.
//!
//! A watcher often reads this panel off a stream, in a video scaled down and with its color blurred,
//! so what a unit has left is written and drawn at sizes that survive that.
//!
//! The panel reads a selection as one [`SelectionCase`] at a time:
//!
//! - Nothing selected is nothing drawn. A box that only says it is empty is a box in the way.
//! - Several units are the console's grid: two rows of six, in the game's order, with a bar under
//!   each for every pool it has. A unit that is morphing is drawn as what it is turning into, with
//!   the egg or cocoon it is for now in its tile's corner: a group of eggs is selected to see what
//!   they will hatch into, which the eggs themselves do not say.
//! - One unit is drawn large beside its name and kills, owner, a bar per pool, the upgrades it
//!   fights with, and what its owner has researched for it.
//! - One building is drawn smaller with its readouts under it, and its upgrades where it has any.
//!   A mineral field, a geyser, or a geyser built on reads out what is left to mine in it, and a
//!   building with others of its kind stacked on it says how many there are.
//! - One thing making something shows the console's queue, or a single slot for anything working
//!   through one thing alone; a building going up shows only its progress.
//! - One transport or bunker with units inside shows them in the console's cargo grid, each as big
//!   as the room it takes up, with the upgrades it fights with beside them.
//!
//! The body is the same height whichever of those is drawn, so the panels stacked on it stay where
//! they are as the watcher clicks from one unit to the next.

use egui::{
    Align, Align2, Area, Color32, Context, Id, Order, Pos2, Rect, Sense, Shape, Stroke, StrokeKind,
    Ui, Vec2, pos2, vec2,
};

use crate::colors::{BLUE10, BLUE60, BLUE80, GREY_BLUE10, GREY_BLUE20, PURPLE70, PURPLE80};
use crate::kit::text;
use crate::kit::widgets::{ResourceGlyph, ResourceRace};
use crate::kit::{motion, theme, tiers, widgets};
use crate::observer::{
    ProductionIcon, StackSlot, centred, paint_player_swatch, paint_text, paint_track, unit_codes,
};
use crate::tr;

/// One selected unit.
pub struct SelectedUnitView {
    /// The game's own icon for this kind of unit.
    pub icon: ProductionIcon,
    /// What the game calls this kind of unit, in the game's language, or `None` where the host has
    /// no name for it.
    pub name: Option<String>,
    /// The color of the player who owns it, and their name.
    pub owner_color: Color32,
    pub owner_name: String,
    /// The game's own slot of the player who owns it, or `None` for a unit nobody owns.
    pub owner: Option<u8>,
    /// Hit points, current and full, or `None` for something the console gives no hit points:
    /// anything invincible, which every mineral field and geyser is.
    pub hit_points: Option<(u32, u32)>,
    /// Shields, current and full, for a unit that has any.
    pub shields: Option<(u32, u32)>,
    /// Energy, current and full, for a unit that has any.
    pub energy: Option<(u32, u32)>,
    /// How many units it has killed, read out wherever it is `Some`, a count of 0 included. For a
    /// transport or a bunker, whose passengers make its kills and keep them, that is what the units
    /// inside it have killed between them. `None` for something that can't kill, so has no count to
    /// read out: without a weapon, that is a building, a transport with nothing aboard that can
    /// kill, a resource, or a unit with nothing to kill with, such as a medic or a larva.
    pub kills: Option<u32>,
    /// The one line the console writes under a unit selected alone. `None` for nothing to say, and
    /// only read out for a unit selected alone, so a host may leave it `None` for any other.
    pub status: Option<UnitStatusView>,
    /// Whether it is a hallucination, which its tile is drawn faded for wherever it is shown.
    pub hallucination: bool,
    /// Whether a parasite is on it, which shows its caster everything it sees, and whether an
    /// optical flare has blinded it for good. Each marks the corner of its tile wherever it is shown.
    pub parasited: bool,
    pub blind: bool,
    /// Whether it is a building rather than a unit.
    pub building: bool,
    /// What is left to mine in it, for a mineral field, a geyser, or the building on a geyser.
    pub resources: Option<ResourcesLeftView>,
    /// How many buildings of its kind stand on its spot, itself among them, for a building with
    /// others stacked on it. `None` for one standing alone. Only read out for a building selected
    /// alone, so a host may leave it `None` for any other.
    pub stacked: Option<u32>,
    /// What it is making, for a building training a unit, researching, or upgrading, and for a
    /// morphing egg or cocoon, or a carrier or reaver building fighters. `None` while it is idle or
    /// is not the kind of thing that makes anything.
    pub production: Option<ProductionProgressView>,
    /// The units inside it, for a transport or a bunker. Empty for anything else, and for a
    /// transport that is empty.
    pub cargo: Vec<CarriedUnitView>,
    /// The upgrades it fights with, in the order the console lists them: its armor, its shields for
    /// a unit that has any, then whatever improves its weapons and its inventory counts. Only read
    /// out for a unit selected alone, so a host may leave it empty for any other.
    pub upgrades: Vec<UnitUpgradeView>,
    /// What its owner has finished researching that changes what it can do, beyond the upgrades it
    /// fights with: the spells it can cast and the upgrades to its speed, range, sight, energy or
    /// capacity. Only read out for a unit selected alone, so a host may leave it empty for any other.
    pub research: Vec<UnitResearchView>,
}

/// One technology or upgrade a unit's owner has finished that this unit makes use of.
pub struct UnitResearchView {
    /// The game's own icon for it.
    pub icon: ProductionIcon,
    /// What the game calls it, for the card that names it under the pointer; `None` where the host
    /// cannot say.
    pub name: Option<String>,
}

/// One unit inside a transport or a bunker.
pub struct CarriedUnitView {
    pub unit: SelectedUnitView,
    /// How much of the room in there it takes up, by the game's own count: 1, 2 or 4 of a
    /// transport's 8. It is what decides how big the unit is drawn.
    pub room: u32,
}

/// The line the console writes under a unit selected alone, in the game's language: what has been
/// done to it, such as a parasite on it or its being a hallucination, or failing that what it is, a
/// detector or a Terran's rank.
pub struct UnitStatusView {
    pub text: String,
    /// The color the console writes it in.
    pub color: StatusColor,
}

/// The colors the console writes its status lines in, each drawn in this overlay's own shade of it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum StatusColor {
    /// The console's text color, for a line that only says what the unit is.
    Default,
    Green,
    Red,
    Yellow,
    White,
}

/// What is left to mine in a resource.
pub struct ResourcesLeftView {
    /// Which resource it holds.
    pub glyph: ResourceGlyph,
    /// Whose art the resource's icon is drawn in, for a geyser a race has built on; `None` for the
    /// bare resource.
    pub race: Option<ResourceRace>,
    pub amount: u32,
}

/// One icon in the console's stat row: an upgrade or weapon level, or an inventory count.
pub struct UnitUpgradeView {
    /// The game's own icon for the upgrade.
    pub icon: ProductionIcon,
    /// The effective upgrade level, including unit-specific armor bonuses such as Chitinous
    /// Plating. Excludes the unit's base armor. For [`UpgradeEffect::Count`], the remaining count.
    pub level: u8,
    /// What the game calls it, for the card that names it under the pointer; `None` where the host
    /// cannot say.
    pub name: Option<String>,
    /// What it comes to on this unit, which the same card puts a number to.
    pub effect: UpgradeEffect,
}

/// What a stat-row icon reports on the unit it is read for.
pub enum UpgradeEffect {
    /// An inventory count on the chip, with its weapon's damage in the tooltip.
    Count {
        damage: u32,
        bonus: u32,
        kind: Option<DamageKind>,
    },
    /// The unit's armor: what it has of its own, what its upgrades add to that, and the size that
    /// decides how much of each kind of damage it takes, `None` for a unit with no such size.
    Armor {
        base: u32,
        bonus: u32,
        size: Option<UnitSize>,
    },
    /// Shield armor, with no base armor and a bonus equal to the chip's upgrade level. Shields take
    /// every kind of damage in full, whatever the unit's size.
    Shields,
    /// The unit's weapons that this upgrade improves, which is two for a unit that fires something
    /// different at air than at ground.
    Damage(Vec<WeaponDamageView>),
}

/// What one of a unit's weapons deals.
pub struct WeaponDamageView {
    /// What the game calls the weapon, or `None` where the host cannot say.
    pub name: Option<String>,
    /// What one hit deals unupgraded, and what the weapon's upgrade adds to that at its level.
    pub base: u32,
    pub bonus: u32,
    /// How many hits one attack is.
    pub hits: u32,
    /// Which sizes of unit it does less to, or `None` for damage that isn't scaled by size.
    pub kind: Option<DamageKind>,
}

/// The kinds of damage that scale with the size of the unit hit.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum DamageKind {
    /// Full damage to every size.
    Normal,
    /// Full damage to small units, half to medium and a quarter to large.
    Concussive,
    /// Full damage to large units, three quarters to medium and half to small.
    Explosive,
}

impl DamageKind {
    /// The color it is marked in, or `None` for the kind that treats every size alike.
    fn color(self) -> Option<Color32> {
        match self {
            DamageKind::Normal => None,
            DamageKind::Concussive => Some(theme::TYPE_CONCUSSIVE),
            DamageKind::Explosive => Some(theme::TYPE_EXPLOSIVE),
        }
    }

    fn label(self) -> String {
        match self {
            DamageKind::Normal => tr!("observer.damageNormal", "Normal damage"),
            DamageKind::Concussive => tr!("observer.damageConcussive", "Concussive damage"),
            DamageKind::Explosive => tr!("observer.damageExplosive", "Explosive damage"),
        }
    }
}

/// The sizes of unit that the kinds of damage tell apart.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum UnitSize {
    Small,
    Medium,
    Large,
}

impl UnitSize {
    /// The color of the damage that does its full amount to this size and less to the others, or
    /// `None` for the size that no such damage does its full amount to.
    fn color(self) -> Option<Color32> {
        match self {
            UnitSize::Small => Some(theme::TYPE_CONCUSSIVE),
            UnitSize::Medium => None,
            UnitSize::Large => Some(theme::TYPE_EXPLOSIVE),
        }
    }

    fn label(self) -> String {
        match self {
            UnitSize::Small => tr!("observer.sizeSmall", "Small unit"),
            UnitSize::Medium => tr!("observer.sizeMedium", "Medium unit"),
            UnitSize::Large => tr!("observer.sizeLarge", "Large unit"),
        }
    }
}

/// What a selected unit is in the middle of making.
pub struct ProductionProgressView {
    /// The game's own icon for what is being made.
    pub icon: ProductionIcon,
    /// What the game calls what is being made, in the game's language, or `None` where the host has
    /// no name for it.
    pub name: Option<String>,
    /// How far along it is, from 0 to 1.
    pub progress: f32,
    /// What is waiting behind it, for a building training units or a carrier or reaver building
    /// fighters, whose queue the console draws as a row of slots; empty while nothing is waiting.
    /// `None` for something with no queue at all: research, an upgrade, or a morph, each of which is
    /// one thing worked through alone.
    pub queue: Option<Vec<ProductionIcon>>,
    /// What is happening to the selected thing where what is being made is the selected thing
    /// itself, a building going up or an archon forming, rather than something coming out of it
    /// or something it is turning into. `None` for those.
    pub subject: Option<SubjectProgress>,
}

/// How the selected thing is becoming itself, for a selection whose progress is its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubjectProgress {
    /// A building going up.
    Construction,
    /// Two templar merging, which are already the archon they form while the merge plays.
    Summoning,
}

impl SelectedUnitView {
    /// How much of what keeps this unit alive it still has, from 0 to 1.
    ///
    /// Shields count into the same fraction as hit points, because they are the same reading to a
    /// watcher: a dragoon at full health with its shields stripped is a dragoon that has just lost
    /// a fight, and a wireframe that stayed green through that would say the opposite.
    ///
    /// A unit the game keeps no health for reads as whole rather than as dead, since a fraction of
    /// nothing is a unit with no health to report rather than one about to die.
    pub fn health_fraction(&self) -> f32 {
        let (mut current, mut full) = self
            .hit_points
            .map_or((0.0, 0.0), |(current, full)| (current as f32, full as f32));
        if let Some((shields, shields_full)) = self.shields {
            current += shields as f32;
            full += shields_full as f32;
        }
        if full <= 0.0 {
            return 1.0;
        }
        (current / full).clamp(0.0, 1.0)
    }

    /// The tint its tile's edge says how much of it is left in, or `None` for something with
    /// nothing that can be worn down, whose edge would only be saying it is whole.
    fn health_edge(&self) -> Option<Color32> {
        (self.hit_points.is_some() || self.shields.is_some())
            .then(|| health_tint(self.health_fraction()))
    }
}

/// Everything the selection panel draws from.
///
/// In the game's own order, which is the order the console's wireframes take: the first unit is the
/// one the game treats as the selection's subject, and the one whose numbers are read out when it
/// stands alone.
#[derive(Default)]
pub struct SelectionView {
    pub units: Vec<SelectedUnitView>,
}

impl SelectionView {
    /// The most units the game lets a selection hold, and the most the grid draws.
    pub const MAX_UNITS: usize = 12;

    /// Which reading this selection is, which is the one thing that decides what the body draws.
    pub fn case(&self) -> SelectionCase {
        match self.units.as_slice() {
            [] => SelectionCase::Empty,
            [subject] if subject.production.is_some() => SelectionCase::Producing,
            [subject] if !subject.cargo.is_empty() => SelectionCase::Loaded,
            // A resource has nothing of a unit's to read out, and what it does have, the panel
            // reads out where a building's go.
            [subject] if subject.building || subject.resources.is_some() => SelectionCase::Building,
            [_] => SelectionCase::Unit,
            _ => SelectionCase::Many,
        }
    }
}

/// One of the readings the console gives a selection, and this panel with it.
///
/// What is being made wins over what is being carried, for the one thing that can be doing both: a
/// bunker's cargo is its guns, but a bunker is only ever making something while it is being
/// repaired into existence, and that is the reading a watcher went to the panel for.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SelectionCase {
    /// Nothing at all is selected.
    Empty,
    /// Several units, read as the grid alone.
    Many,
    /// One unit, read out as its own numbers and the upgrades it fights with.
    Unit,
    /// One building, read out as its own numbers and the upgrades it fights with.
    Building,
    /// One unit or building with something on the way out of it.
    Producing,
    /// One unit or building with units inside it.
    Loaded,
}

/// How wide the panel is, in overlay points: about what the console's own middle section takes at
/// the design's scale, which is narrower than the production and control-group panels.
pub const PANEL_WIDTH: f32 = 460.0;

/// The room inside the panel's chrome.
const CONTENT_WIDTH: f32 = PANEL_WIDTH - 24.0;

/// Size of the tile a selection of one is drawn at, standing in for the console's wireframe.
const SUBJECT_TILE: f32 = 64.0;

/// Width of the column the subject is drawn in, with its readouts under it. Wider than the tile, so
/// a building's four-digit hit points fit under it on one line.
const SUBJECT_COLUMN: f32 = 92.0;

/// Height of one readout under the subject, and the gap between the tile and the first of them.
const READOUT_ROW: f32 = 20.0;
const READOUT_LEAD: f32 = 4.0;

/// The most readouts there are: shields, hit points and energy.
const READOUTS: usize = 3;

/// How tall the subject's column is at its tallest, with every readout under the tile.
const SUBJECT_HEIGHT: f32 = SUBJECT_TILE + READOUT_LEAD + READOUT_ROW * READOUTS as f32;

/// Gap between the subject's column and the text beside it.
const COLUMN_GAP: f32 = 16.0;

/// Where the text column starts, and how wide it is.
const TEXT_LEFT: f32 = SUBJECT_COLUMN + COLUMN_GAP;
const TEXT_WIDTH: f32 = CONTENT_WIDTH - TEXT_LEFT;

/// Height of the line the subject's name heads the text column with.
const NAME_ROW: f32 = 22.0;

/// Size of the square of the owner's color, the gap between it and their name, and the height of
/// the line the two of them share.
const OWNER_SWATCH: f32 = 14.0;
const OWNER_GAP: f32 = 8.0;
const OWNER_ROW: f32 = 18.0;

/// Gap under the owner's line.
const OWNER_LEAD: f32 = 6.0;

/// Text size of the subject's status, which shares the owner's line.
const STATUS_SIZE: f32 = 13.0;

/// How much of itself a hallucination's icon is drawn at, and how strongly the dashes around its tile
/// are.
const HALLUCINATION_ALPHA: f32 = 0.4;
const HALLUCINATION_EDGE_ALPHA: f32 = 0.6;
const HALLUCINATION_DASH: f32 = 4.0;
const HALLUCINATION_DASH_GAP: f32 = 3.0;

/// The mark a lasting spell leaves on a tile's corner: a disc this share of the tile across, kept
/// between a size the spell's glyph can still be made out at and one that would crowd the unit, set
/// in from the corner far enough to keep clear of the tile's edge, and a gap from the next mark
/// along where a unit has two.
const SPELL_MARK_SHARE: f32 = 0.36;
const SPELL_MARK_MIN: f32 = 13.0;
const SPELL_MARK_MAX: f32 = 24.0;
const SPELL_MARK_INSET: f32 = theme::SPACE_XS;
const SPELL_MARK_GAP: f32 = 2.0;
/// How much of the disc the spell's glyph spans.
const SPELL_GLYPH_SHARE: f32 = 0.68;
/// The color a spell's mark is drawn in: the green the console names a parasite or blindness in.
const SPELL_MARK_COLOR: Color32 = theme::TEXT_POSITIVE;

/// The badge a morphing unit's small tile carries in its bottom right corner, showing the egg or
/// cocoon it is for now: a square under half the tile across, kept between a size the icon can
/// still be made out at and one that would hide what the tile shows the unit turning into, set in
/// from the corner far enough to keep clear of the tile's edge, with the icon fitted into it with a
/// little padding all round.
const MORPH_BADGE_SHARE: f32 = 0.42;
const MORPH_BADGE_MIN: f32 = 16.0;
const MORPH_BADGE_MAX: f32 = 28.0;
const MORPH_BADGE_INSET: f32 = 2.0;
const MORPH_BADGE_PADDING: f32 = 2.0;
/// How opaque the badge's dark ground is, and how strongly its edge is drawn: enough to part the
/// badge from the icon under it.
const MORPH_BADGE_GROUND_ALPHA: f32 = 0.94;
const MORPH_BADGE_EDGE_ALPHA: f32 = 0.55;
/// Text size of the code written in the badge where the host has no icon to draw.
const MORPH_BADGE_CODE_SIZE: f32 = 9.0;

/// The most of the owner's line the subject's status may take. The game's own lines fit in it, so a
/// long owner's name gives way to one of those, and a longer status is cut short here instead.
const STATUS_SHARE: f32 = 0.5;

/// How much of the text column the name and the owner's line take, above whatever the reading
/// draws under them.
const HEADER_HEIGHT: f32 = NAME_ROW + OWNER_ROW + OWNER_LEAD;

/// Height of a tally at the end of the row of upgrades (a unit's kills, a building's stack), and
/// the gap between its label and its count.
const TALLY_ROW: f32 = 16.0;
const TALLY_LABEL_GAP: f32 = theme::SPACE_SM;

/// Height of the line saying what is left to mine in a resource, the side of its glyph, and the
/// gap between the two. The amount is a resource's one readout, so it is written like any other.
const RESOURCES_ROW: f32 = 22.0;
const RESOURCES_GLYPH: f32 = 18.0;
const RESOURCES_GAP: f32 = theme::SPACE_SM;

/// The shape of the grid, which is the console's own: two rows of six.
const GRID_COLUMNS: usize = 6;
const GRID_ROWS: usize = 2;

/// Side of one slot of the grid, the largest at which two rows of slots and the bars under them fit
/// the body, and the gap between two slots.
const GRID_SLOT: f32 = 47.0;
const GRID_GAP: f32 = 8.0;

/// The bars under a slot of the grid: one for each of a unit's pools.
const GRID_BARS: TileBars = TileBars {
    thickness: 5.0,
    gap: 2.0,
    energy: true,
};

/// How tall one row of the grid is, its bars included: room for all three of a unit's pools, so the
/// rows stand in the same place whatever is selected.
const GRID_ROW: f32 = GRID_SLOT + (GRID_BARS.gap + GRID_BARS.thickness) * READOUTS as f32;

/// The bars under a unit in the cargo grid, which has no room for one for energy.
const CARGO_BARS: TileBars = TileBars {
    thickness: 3.0,
    gap: 2.0,
    energy: false,
};

/// Gap between the two rows of a grid of small tiles.
const GRID_ROW_GAP: f32 = 6.0;

/// How tall one row of the cargo grid is for cells `side` tall, their bars included. Every row has
/// room for a shield bar, so a row's bars line up whichever of its units have shields.
const fn tile_row(side: f32) -> f32 {
    side + (CARGO_BARS.gap + CARGO_BARS.thickness) * 2.0
}

/// The shape of the cargo grid, which is the console's own: two rows of four cells, of which a unit
/// takes one, a whole column or two whole columns by how much room it takes up.
const CARGO_COLUMNS: usize = 4;
const CARGO_ROWS: usize = 2;

/// Size of one cell of the cargo grid, and the gap between two columns of them. Wider than the
/// console's cells, because an icon keeps its proportions and so can only be as large as its column
/// is wide: any narrower, and a goliath would be drawn no bigger than a marine.
const CARGO_CELL_WIDTH: f32 = 50.0;
const CARGO_CELL_HEIGHT: f32 = 35.0;
const CARGO_GAP: f32 = 6.0;

/// How wide and how tall the cargo grid is, the bars under its second row included.
const CARGO_WIDTH: f32 =
    CARGO_CELL_WIDTH * CARGO_COLUMNS as f32 + CARGO_GAP * (CARGO_COLUMNS as f32 - 1.0);
const CARGO_HEIGHT: f32 = tile_row(CARGO_CELL_HEIGHT) * CARGO_ROWS as f32 + GRID_ROW_GAP;

/// Gap between the cargo grid and the upgrades beside it.
const CARGO_UPGRADES_GAP: f32 = 12.0;

/// The most upgrades anything carrying units fights with: a shuttle's armor and its shields. Nothing
/// that carries units has a weapon of its own.
const MAX_CARGO_UPGRADES: usize = 2;

/// How tall the panel's body is: its tallest reading, which is the subject's column, a full head of
/// text over the cargo grid, or a unit's head of text over its pools and its row of upgrades.
/// Every other reading is laid out in the same height, so that the panels stacked on this one stay
/// put.
const BODY_HEIGHT: f32 = max(
    max(SUBJECT_HEIGHT, HEADER_HEIGHT + CARGO_HEIGHT),
    HEADER_HEIGHT + POOL_LEAD + POOL_ROW * READOUTS as f32 + POOL_TAIL + UPGRADE_CHIP,
);

const fn max(a: f32, b: f32) -> f32 {
    if a > b { a } else { b }
}

/// The grid is the selection: a slot fewer than the game hands out would drop units off the end of
/// a full selection with nothing to say it had. And it is drawn inside the body.
const _: () = assert!(GRID_COLUMNS * GRID_ROWS == SelectionView::MAX_UNITS);
const _: () = assert!(GRID_ROW * GRID_ROWS as f32 + GRID_ROW_GAP <= BODY_HEIGHT);
const _: () = assert!(
    GRID_SLOT * GRID_COLUMNS as f32 + GRID_GAP * (GRID_COLUMNS as f32 - 1.0) <= CONTENT_WIDTH
);

/// How many slots the console's queue has, which is how many units a building can have waiting.
const QUEUE_SLOTS: usize = 5;

/// Side of one queue slot, and the gap between two of them.
const QUEUE_SLOT: f32 = 36.0;
const QUEUE_GAP: f32 = 6.0;

/// Width of the queue's row of slots.
const QUEUE_WIDTH: f32 = QUEUE_SLOT * QUEUE_SLOTS as f32 + QUEUE_GAP * (QUEUE_SLOTS as f32 - 1.0);

/// A progress line: the name of what is being made, then the bar of how far along it is with the
/// percentage after it, and the gap between the two rows.
const PROGRESS_NAME_ROW: f32 = 16.0;
const PROGRESS_NAME_LEAD: f32 = 2.0;
const PROGRESS_ROW: f32 = 14.0;
const PROGRESS_HEIGHT: f32 = PROGRESS_NAME_ROW + PROGRESS_NAME_LEAD + PROGRESS_ROW;

/// Gap between a queue and the progress line under it, and between that line and the row of
/// upgrades. Small, because the name and the bar are each centred in a row taller than they are:
/// with the rows' own slack, the queue, the name's letters, the bar and the upgrades come out
/// about evenly spaced.
const QUEUE_PROGRESS_LEAD: f32 = 3.0;

/// How tall the progress line under a queue is: the name's row directly over the bar's, without
/// the gap a line beside a lone slot has between the two.
const QUEUE_PROGRESS_HEIGHT: f32 = PROGRESS_NAME_ROW + PROGRESS_ROW;

/// Width of the percentage at the end of a progress bar, and the gap before it.
const PERCENT_WIDTH: f32 = 40.0;
const PERCENT_GAP: f32 = 8.0;

/// How thick a progress bar is.
const PROGRESS_TRACK: f32 = 5.0;

/// A queue and the progress line under it fit between the head of the text column and the row of
/// upgrades, and a progress line with no queue sits beside its one slot.
const _: () = assert!(
    HEADER_HEIGHT + QUEUE_SLOT + QUEUE_PROGRESS_LEAD * 2.0 + QUEUE_PROGRESS_HEIGHT
        <= BODY_HEIGHT - UPGRADE_CHIP
);
const _: () = assert!(QUEUE_WIDTH + PERCENT_GAP + PERCENT_WIDTH <= TEXT_WIDTH);
const _: () = assert!(PROGRESS_HEIGHT <= QUEUE_SLOT);

/// A shuttle's upgrades fit beside the cargo grid.
const _: () = assert!(
    CARGO_WIDTH
        + CARGO_UPGRADES_GAP
        + UPGRADE_CHIP * MAX_CARGO_UPGRADES as f32
        + UPGRADE_GAP * (MAX_CARGO_UPGRADES as f32 - 1.0)
        <= TEXT_WIDTH
);

/// Text size of a unit's code on the subject's tile, on a small tile, and on a queue slot.
const SUBJECT_CODE_SIZE: f32 = 16.0;
const SLOT_CODE_SIZE: f32 = 12.0;
const QUEUE_CODE_SIZE: f32 = 11.0;

/// Text size of the subject's name, of its pools' numbers, of the owner's name, of a tally's count,
/// and of the name and the percentage on a progress line.
const NAME_SIZE: f32 = 17.0;
const READOUT_SIZE: f32 = 18.0;
const OWNER_NAME_SIZE: f32 = 15.0;
const TALLY_SIZE: f32 = 15.0;
const PROGRESS_NAME_SIZE: f32 = 13.0;
const PERCENT_SIZE: f32 = 14.0;

/// How much of itself an empty queue slot is drawn at: faint, because it is the queue's shape rather
/// than anything in it.
const EMPTY_ALPHA: f32 = 0.32;

/// Size of the tile a unit selected alone is drawn at: most of the body's height, since the unit is
/// the whole of what the reading is about.
const UNIT_TILE: f32 = 112.0;

/// Text size of a unit's code on that tile.
const UNIT_CODE_SIZE: f32 = 22.0;

/// Where the text column beside that tile starts, and how wide it is.
const UNIT_TEXT_LEFT: f32 = UNIT_TILE + COLUMN_GAP;
const UNIT_TEXT_WIDTH: f32 = CONTENT_WIDTH - UNIT_TEXT_LEFT;

/// Height of one pool's line under the owner's, how thick its bar is, and the gap between the bar
/// and the numbers after it.
const POOL_ROW: f32 = 18.0;
const POOL_TRACK: f32 = 8.0;
const POOL_VALUE_GAP: f32 = 10.0;

/// Gaps above a unit's pools, past the lead under the owner's line, and below them, before its
/// upgrades. The pools are a reading of their own between the two, so they are set apart from each
/// by more than the lines inside either are from one another.
const POOL_LEAD: f32 = 2.0;
const POOL_TAIL: f32 = 16.0;

/// Size of one upgrade chip, and the gap between two of them. Large, as the game's console draws
/// them: how far a unit has been upgraded decides a fight, and a watcher reads it off a stream.
const UPGRADE_CHIP: f32 = 44.0;
const UPGRADE_GAP: f32 = 6.0;

/// The most upgrades a unit fights with: its armor, its shields, and one for each of its two
/// weapons.
const MAX_UPGRADES: usize = 4;

/// Gap between the upgrades a unit fights with and what has been researched for it, wider than the
/// gap inside either run so the row reads as the two of them.
const RESEARCH_LEAD: f32 = 14.0;

/// The most chips a lone unit's row holds, its upgrades and its research together: a scout's four
/// upgrades and two pieces of research, an arbiter's three and three, a ghost's or a hydralisk's
/// two and four.
const MAX_ROW_CHIPS: usize = 6;

/// Text size of an upgrade's level, which sits on a dark plate of its own in the chip's corner, the
/// way the game's console sets it, so the number reads clearly over any icon.
const LEVEL_SIZE: f32 = 16.0;

/// Room around the level inside its plate, across and down.
const LEVEL_PAD: Vec2 = vec2(4.0, 0.0);

/// Text size of the number a host with no atlas writes in place of an upgrade's icon.
const UPGRADE_CODE_SIZE: f32 = 13.0;

/// How wide a row of the most upgrades a unit has is.
const UPGRADE_ROW_WIDTH: f32 =
    UPGRADE_CHIP * MAX_UPGRADES as f32 + UPGRADE_GAP * (MAX_UPGRADES as f32 - 1.0);

/// The room a tally needs: its label in the longest of our languages, a three-digit count, and a
/// gap from whatever it stands beside.
const TALLY_ROOM: f32 = 104.0;

/// The unit's tile fits the body; its pools all fit between the owner's line and the row along the
/// bottom; that row holds the most chips a unit has; and the kills leave most of the name's line to
/// the name.
const _: () = assert!(UNIT_TILE <= BODY_HEIGHT);
const _: () = assert!(
    HEADER_HEIGHT + POOL_LEAD + POOL_ROW * READOUTS as f32 + POOL_TAIL
        <= BODY_HEIGHT - UPGRADE_CHIP
);
const _: () = assert!(
    UPGRADE_CHIP * MAX_ROW_CHIPS as f32
        + UPGRADE_GAP * (MAX_ROW_CHIPS as f32 - 2.0)
        + RESEARCH_LEAD
        <= UNIT_TEXT_WIDTH
);
const _: () = assert!(TALLY_ROOM < UNIT_TEXT_WIDTH * 0.5);

/// Under a building's header the row of upgrades sits clear of a lone slot and of the progress
/// line beside it, of the progress line a building going up has in their place, and of what is left
/// in a resource; and the row leaves the end of the narrower text column a building is read out
/// with room for its stack.
const _: () = assert!(
    HEADER_HEIGHT + max(max(QUEUE_SLOT, PROGRESS_HEIGHT), RESOURCES_ROW) + theme::SPACE_SM
        <= BODY_HEIGHT - UPGRADE_CHIP
);
const _: () = assert!(UPGRADE_ROW_WIDTH + TALLY_ROOM <= TEXT_WIDTH);

/// How tall the panel is on screen, chrome included.
pub(crate) const PANEL_HEIGHT: f32 = BODY_HEIGHT + tiers::PANEL_MARGIN_HEIGHT;

/// What the selection panel did this frame.
pub struct SelectionOutcome {
    /// Where the panel was drawn.
    pub rect: Rect,
    /// A unit of the selection the watcher clicked.
    pub clicked: Option<SelectedUnitClick>,
    /// Where on screen the grid of a selection of several drew each unit's tile, by the unit's
    /// place in [`SelectionView::units`]. Empty while the panel draws any other reading, and while
    /// it is on its way out.
    pub tiles: Vec<Rect>,
}

/// What the panel's body did this frame.
struct BodyOutcome {
    clicked: Option<SelectedUnitClick>,
    /// The grid's tiles, by unit (see [`SelectionOutcome::tiles`]).
    tiles: Vec<Rect>,
}

/// A click on one of the selected units, by its place in [`SelectionView::units`].
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum SelectedUnitClick {
    /// A click with neither Shift nor Ctrl held: select that unit alone, or for a unit already
    /// selected alone, look at it.
    Pick(usize),
    /// A click with Shift held, Ctrl or not: take that unit out of the selection, as the game's
    /// console does.
    Deselect(usize),
    /// A click with Ctrl held: keep only the units of the selection of that unit's kind, as the
    /// game's console does.
    PickKind(usize),
    /// A right click: have the game's view follow that unit, as a right click on it in the game
    /// does in a replay.
    Follow(usize),
}

/// Draws the selection panel in `slot`, fading and sliding it in and out. Returns nothing at all
/// once it is gone, and nothing while nothing is selected or the slot has no room for it.
/// `dock_beside` is whether the observer dock stands against the panel's right edge, the two drawn
/// as one panel with the selection's edge dividing them.
pub fn render_selection_view(
    view: &SelectionView,
    ctx: &Context,
    shown: bool,
    slot: StackSlot,
    dock_beside: bool,
) -> Option<SelectionOutcome> {
    let id = Id::new("sb_selection_panel");
    let placed = slot.place(PANEL_WIDTH);
    // Pinned by its own bottom-left corner rather than by its middle: an area anchored by its
    // middle is placed from its size, which a panel coming back on screen does not know until it has
    // been laid out once, and would arrive sideways from half its width away.
    let area = Area::new(id)
        .pivot(Align2::LEFT_BOTTOM)
        .fixed_pos(pos2(placed.left, slot.screen_bottom - slot.bottom))
        .order(Order::Foreground);
    let shown = shown && view.case() != SelectionCase::Empty && fits(slot);
    let joined = dock_beside.then_some(tiers::Joined {
        edge: tiers::Edge::Right,
        divides: true,
    });
    let inner = motion::presence_area(ctx, id.with("presence"), shown, area, |ui| {
        tiers::tier0_panel_joined(ui, joined, |ui| {
            // The body is placed by the sizes written here and by nothing else: this is a fixed
            // layout, and egui's own item spacing would add to every gap in it.
            ui.spacing_mut().item_spacing = vec2(0.0, 0.0);
            ui.set_width(CONTENT_WIDTH);
            draw_body(ui, view)
        })
        .inner
    })?;
    // The panel's entrance slides its layer, which moves what is drawn in it on screen but not the
    // rects it was laid out with.
    let to_screen = ctx
        .layer_transform_to_global(inner.response.layer_id)
        .unwrap_or_default();
    let tiles = if shown {
        inner
            .inner
            .tiles
            .into_iter()
            .map(|t| to_screen * t)
            .collect()
    } else {
        Vec::new()
    };
    Some(SelectionOutcome {
        rect: inner.response.rect,
        clicked: inner.inner.clicked,
        tiles,
    })
}

/// Whether the panel has room in `slot`.
pub(crate) fn fits(slot: StackSlot) -> bool {
    slot.room() >= PANEL_HEIGHT
}

fn draw_body(ui: &mut Ui, view: &SelectionView) -> BodyOutcome {
    let (body, _) = ui.allocate_exact_size(vec2(CONTENT_WIDTH, BODY_HEIGHT), Sense::hover());
    let case = view.case();
    let clicked = match case {
        SelectionCase::Empty => None,
        SelectionCase::Many => return draw_grid(ui, body, &view.units),
        SelectionCase::Unit => view
            .units
            .first()
            .and_then(|subject| draw_unit(ui, body, subject)),
        SelectionCase::Building | SelectionCase::Producing | SelectionCase::Loaded => view
            .units
            .first()
            .and_then(|subject| draw_subject(ui, body, subject, case)),
    };
    BodyOutcome {
        clicked,
        tiles: Vec::new(),
    }
}

/// Makes `tile` the target for the unit at `index` of the selection, washing it while the pointer
/// is over it or pressing it.
fn unit_target(ui: &Ui, tile: Rect, index: usize) -> Option<SelectedUnitClick> {
    let response = ui.interact(
        tile,
        ui.id().with(("sb_selected_unit", index)),
        Sense::click(),
    );
    widgets::state_overlay(ui, &response, tile, theme::radius(theme::RADIUS_CHIP));
    if response.secondary_clicked() {
        Some(SelectedUnitClick::Follow(index))
    } else if response.clicked() {
        // The keys held as the button came up, which the host reads off the click itself; the
        // frame's own modifiers are read later, after a quickly let go Shift is already up.
        // Shift wins over Ctrl, as it does on the game's console.
        let modifiers = ui.input(|input| {
            input
                .events
                .iter()
                .rev()
                .find_map(|event| match event {
                    egui::Event::PointerButton {
                        button: egui::PointerButton::Primary,
                        pressed: false,
                        modifiers,
                        ..
                    } => Some(*modifiers),
                    _ => None,
                })
                .unwrap_or(input.modifiers)
        });
        Some(if modifiers.shift {
            SelectedUnitClick::Deselect(index)
        } else if modifiers.ctrl {
            SelectedUnitClick::PickKind(index)
        } else {
            SelectedUnitClick::Pick(index)
        })
    } else {
        None
    }
}

/// Draws the grid of small tiles, filling each column from top to bottom in the game's order, and
/// what the selection has killed between them where a unit selected alone has its kills.
///
/// Centered in the body: with no column of text beside it the grid is the whole of what the panel has
/// to say, but for that one number.
fn draw_grid(ui: &Ui, body: Rect, units: &[SelectedUnitView]) -> BodyOutcome {
    let mut clicked = None;
    let mut tiles = Vec::with_capacity(units.len().min(SelectionView::MAX_UNITS));
    let size = vec2(
        GRID_SLOT * GRID_COLUMNS as f32 + GRID_GAP * (GRID_COLUMNS as f32 - 1.0),
        GRID_ROW * GRID_ROWS as f32 + GRID_ROW_GAP,
    );
    let grid = Rect::from_center_size(body.center(), size);
    for (index, unit) in units.iter().take(SelectionView::MAX_UNITS).enumerate() {
        let column = (index / GRID_ROWS) as f32;
        let row = (index % GRID_ROWS) as f32;
        let tile = Rect::from_min_size(
            pos2(
                grid.left() + column * (GRID_SLOT + GRID_GAP),
                grid.top() + row * (GRID_ROW + GRID_ROW_GAP),
            ),
            vec2(GRID_SLOT, GRID_SLOT),
        );
        paint_small_tile(ui, tile, unit, SLOT_CODE_SIZE, GRID_BARS);
        clicked = clicked.or(unit_target(ui, tile, index));
        tiles.push(tile);
    }
    // Only from the units with kills of their own to read out, and none at all for a selection
    // without any, such as a group of shuttles and observers.
    let kills = units
        .iter()
        .take(SelectionView::MAX_UNITS)
        .filter_map(|unit| unit.kills)
        .reduce(u32::saturating_add);
    // Labelled where a unit selected alone has its kills read out, at the right end of the line its
    // name heads, with the count under the label rather than beside it: the strip the grid leaves
    // there is narrow, and a count of a few digits beside the label would run over the grid's last
    // column. Both are kept to that strip, so a label too long for it in some language is cut
    // short rather than drawn over the grid.
    if let Some(kills) = kills {
        let line = Rect::from_min_max(
            pos2(grid.right() + GRID_GAP, body.top()),
            pos2(body.right(), body.top() + NAME_ROW),
        );
        let label = centred(line, TALLY_ROW);
        paint_text(
            ui,
            label,
            &text::column_label(),
            &tr!("observer.selectionKills", "Kills"),
            Align::RIGHT,
        );
        paint_text(
            ui,
            label.translate(vec2(0.0, TALLY_ROW)),
            &text::numeral(TALLY_SIZE),
            &kills.to_string(),
            Align::RIGHT,
        );
    }
    BodyOutcome { clicked, tiles }
}

/// Draws a building, or anything making or carrying something: the subject with what it has left
/// under it, then its name and whose it is beside it, and whatever it is making or carrying under
/// that.
///
/// Its kills are at that name line's other end wherever the host has any to read out (see
/// [`SelectedUnitView::kills`]). The upgrades it fights with run along the bottom of the text
/// column, as a unit's do, wherever the reading leaves that row free, followed by what its owner
/// has researched for it and with how many of it are stacked at that row's other end. Whatever is
/// being made sits above that row, so the subject reads the same whether or not it is making
/// anything.
fn draw_subject(
    ui: &Ui,
    body: Rect,
    unit: &SelectedUnitView,
    case: SelectionCase,
) -> Option<SelectedUnitClick> {
    let column = Rect::from_min_size(body.left_top(), vec2(SUBJECT_COLUMN, BODY_HEIGHT));
    let tile = Rect::from_min_size(
        pos2(column.center().x - SUBJECT_TILE * 0.5, column.top()),
        vec2(SUBJECT_TILE, SUBJECT_TILE),
    );
    paint_unit_tile(ui, tile, unit, unit.health_edge(), SUBJECT_CODE_SIZE);
    let clicked = unit_target(ui, tile, 0);
    draw_readouts(ui, column, tile.bottom() + READOUT_LEAD, unit);

    let text = Rect::from_min_size(
        pos2(body.left() + TEXT_LEFT, body.top()),
        vec2(TEXT_WIDTH, BODY_HEIGHT),
    );
    let below = draw_header(ui, text, unit);
    match (case, &unit.production) {
        (SelectionCase::Producing, Some(production)) => draw_production(ui, below, production),
        (SelectionCase::Loaded, _) => {
            draw_cargo(ui, below, &unit.cargo);
            // Along the floor of the body like every other reading's, but beside the grid, which
            // takes up the height of the row they would otherwise have.
            let beside = Rect::from_min_max(
                pos2(
                    below.left() + CARGO_WIDTH + CARGO_UPGRADES_GAP,
                    text.bottom() - UPGRADE_CHIP,
                ),
                text.max,
            );
            let shown = unit.upgrades.len().min(MAX_CARGO_UPGRADES);
            draw_chips(ui, beside, &unit.upgrades[..shown], &[]);
        }
        (SelectionCase::Building, _) => {
            if let Some(resources) = &unit.resources {
                draw_resources_left(ui, below, resources);
            }
        }
        _ => {}
    }
    // Every reading but the cargo grid's leaves the floor of the body free for the row of upgrades,
    // a queue and its progress line ending just above it.
    if case != SelectionCase::Loaded {
        let row = Rect::from_min_max(pos2(text.left(), text.bottom() - UPGRADE_CHIP), text.max);
        draw_chips(ui, row, &unit.upgrades, &unit.research);
        if let Some(stacked) = unit.stacked {
            draw_tally(
                ui,
                row,
                &tr!("observer.selectionStacked", "Stacked"),
                stacked,
            );
        }
    }
    clicked
}

/// Draws what is left to mine in a resource along the top of `rect`: its glyph, then the amount in
/// the resource's own color.
fn draw_resources_left(ui: &Ui, rect: Rect, resources: &ResourcesLeftView) {
    let line = Rect::from_min_size(rect.left_top(), vec2(rect.width(), RESOURCES_ROW));
    let glyph = Rect::from_center_size(
        pos2(line.left() + RESOURCES_GLYPH * 0.5, line.center().y),
        Vec2::splat(RESOURCES_GLYPH),
    );
    widgets::paint_resource_icon(ui.painter(), glyph, resources.glyph, resources.race, 1.0);
    paint_text(
        ui,
        Rect::from_min_max(pos2(glyph.right() + RESOURCES_GAP, line.top()), line.max),
        &pool_number_spec().with_color(resources.glyph.color()),
        &resources.amount.to_string(),
        Align::LEFT,
    );
}

/// Draws a unit selected alone: the unit drawn large, and beside it its name with what it has killed
/// at that line's other end, whose it is, a bar for each pool it has, and the row of the upgrades it
/// fights with followed by what its owner has researched for it.
///
/// The bars are packed from the top, as many as the unit has pools, while the row of chips keeps to
/// the bottom of the body, so the chips stay where the eye left them as the watcher clicks from a
/// marine to a medic.
fn draw_unit(ui: &Ui, body: Rect, unit: &SelectedUnitView) -> Option<SelectedUnitClick> {
    let tile = Rect::from_center_size(
        pos2(body.left() + UNIT_TILE * 0.5, body.center().y),
        vec2(UNIT_TILE, UNIT_TILE),
    );
    paint_unit_tile(ui, tile, unit, unit.health_edge(), UNIT_CODE_SIZE);
    let clicked = unit_target(ui, tile, 0);

    let text = Rect::from_min_size(
        pos2(body.left() + UNIT_TEXT_LEFT, body.top()),
        vec2(UNIT_TEXT_WIDTH, BODY_HEIGHT),
    );
    let below = draw_header(ui, text, unit);
    let pools = pools(unit);
    let columns = PoolColumns::of(ui, &pools);
    for (index, &(pool, color)) in pools.iter().enumerate() {
        let line = Rect::from_min_size(
            pos2(
                below.left(),
                below.top() + POOL_LEAD + index as f32 * POOL_ROW,
            ),
            vec2(below.width(), POOL_ROW),
        );
        let track = centred(
            Rect::from_min_max(
                line.left_top(),
                pos2(
                    line.right() - columns.width() - POOL_VALUE_GAP,
                    line.bottom(),
                ),
            ),
            POOL_TRACK,
        );
        paint_track(ui, track, pool_fraction(pool), color);
        // Beside its bar, each line ends against the panel's edge, where the eye finds it from the
        // bar's end.
        let slash = slash_ending_at(ui, line.right(), pool);
        paint_pool_numbers(ui, line, slash, pool, color);
    }

    let row = Rect::from_min_max(pos2(text.left(), text.bottom() - UPGRADE_CHIP), text.max);
    draw_chips(ui, row, &unit.upgrades, &unit.research);
    clicked
}

/// Draws the head of the text column: the subject's name with its kills at that line's right end,
/// then whose it is, with its status at that line's right end. Returns the room left under them.
///
/// A unit the host has no name for leaves no gap for one, unless it has kills to put there: the
/// owner's line heads the column instead. Nor does a unit nobody owns, a mineral field or a critter,
/// whose line would be an empty bar, unless it has a status to say.
fn draw_header(ui: &Ui, text: Rect, unit: &SelectedUnitView) -> Rect {
    let mut top = text.top();
    if unit.name.is_some() || unit.kills.is_some() {
        let mut line = Rect::from_min_size(pos2(text.left(), top), vec2(text.width(), NAME_ROW));
        if let Some(count) = unit.kills {
            let label = tr!("observer.selectionKills", "Kills");
            line.max.x -= draw_tally(ui, line, &label, count) + OWNER_GAP;
        }
        if let Some(name) = &unit.name {
            paint_text(
                ui,
                line,
                &text::body(NAME_SIZE, text::BodyWeight::Semibold),
                name,
                Align::LEFT,
            );
        }
        top += NAME_ROW;
    }
    if unit.owner.is_some() || unit.status.is_some() {
        let mut line = Rect::from_min_size(pos2(text.left(), top), vec2(text.width(), OWNER_ROW));
        if let Some(status) = &unit.status {
            // The owner is what the line is for, so a status long enough to crowd it out is the
            // one cut short, past the share of the line it may take.
            let room = if unit.owner.is_some() {
                line.width() * STATUS_SHARE
            } else {
                line.width()
            };
            let status_line = Rect::from_min_max(pos2(line.right() - room, line.top()), line.max);
            let status_width = draw_status(ui, status_line, status);
            line.max.x -= status_width + OWNER_GAP;
        }
        if unit.owner.is_some() {
            draw_owner(ui, line, unit);
        }
        top += OWNER_ROW;
    }
    Rect::from_min_max(pos2(text.left(), top + OWNER_LEAD), text.max)
}

/// Draws the subject's status against the right end of `line`. Returns how wide it is, which the
/// owner's name gives up.
fn draw_status(ui: &Ui, line: Rect, status: &UnitStatusView) -> f32 {
    let color = match status.color {
        StatusColor::Default => theme::TEXT_DIM,
        StatusColor::Green => theme::TEXT_POSITIVE,
        StatusColor::Red => theme::TEXT_NEGATIVE,
        StatusColor::Yellow => theme::TEXT_WARNING,
        StatusColor::White => theme::TEXT_PRIMARY,
    };
    let spec = text::body(STATUS_SIZE, text::BodyWeight::Semibold).with_color(color);
    let width = spec.galley(ui, &status.text).size().x.min(line.width());
    paint_text(ui, line, &spec, &status.text, Align::RIGHT);
    width
}

/// The color a subject's energy is drawn and written in, which is as bright as its shields' blue
/// rather than the grid's deeper purple: its number has to read as well as theirs does.
const ENERGY_COLOR: Color32 = PURPLE80;

/// The subject's pools as the console lists them, each in the color it is written in: shields for a
/// unit that has them, then hit points for a unit that has them, then energy for a unit that has it.
///
/// Hit points are written in the color of how many of them are left, shields aside, so a building
/// whose shields are down still reads as whole where its hit points are. The tile's edge is what
/// counts shields in.
fn pools(unit: &SelectedUnitView) -> Vec<((u32, u32), Color32)> {
    let mut pools = Vec::with_capacity(READOUTS);
    if let Some(shields) = unit.shields {
        pools.push((shields, BLUE80));
    }
    if let Some(hit_points) = unit.hit_points {
        pools.push((hit_points, health_tint(pool_fraction(hit_points))));
    }
    if let Some(energy) = unit.energy {
        pools.push((energy, ENERGY_COLOR));
    }
    pools
}

/// How full a pool is, from 0 to 1. A pool with no room in it at all reads as full.
fn pool_fraction((current, full): (u32, u32)) -> f32 {
    if full == 0 {
        1.0
    } else {
        (current as f32 / full as f32).clamp(0.0, 1.0)
    }
}

/// How much of its hit points a unit has left, from 0 to 1, shields aside: the hit point bar's own
/// reading, where the tile's tint is of everything keeping the unit alive.
fn hit_point_fraction(unit: &SelectedUnitView) -> f32 {
    unit.hit_points.map_or(1.0, pool_fraction)
}

/// Draws what the subject has left, one line each, the way the console writes them under its
/// wireframe, as [`pools`] lists and colors them.
///
/// Each line is centered under the tile on its own, as the console centers them under its
/// wireframe: a line set in a column sized for a longer one reads as pushed off the tile's middle.
/// Digits are all as wide as each other, so a value ticking down leaves its line where it is until
/// it loses a digit.
fn draw_readouts(ui: &Ui, column: Rect, top: f32, unit: &SelectedUnitView) {
    for (index, (pool, color)) in pools(unit).into_iter().enumerate() {
        let line = Rect::from_min_size(
            pos2(column.left(), top + index as f32 * READOUT_ROW),
            vec2(column.width(), READOUT_ROW),
        );
        let spec = pool_number_spec();
        let current = spec.galley(ui, &pool.0.to_string()).size().x;
        let full = spec.galley(ui, &format!("/{}", pool.1)).size().x;
        let slash = column.center().x - (current + full) * 0.5 + current;
        paint_pool_numbers(ui, line, slash, pool, color);
    }
}

/// How wide the two sides of a subject's pool numbers are at their largest: the current value, and
/// the slash with the full one. Taken from the largest full value, so a value ticking down leaves
/// the columns where they are, or from a current value past it, which only a map that writes its
/// own pools has. Digits are all as wide as each other, so the largest value is also the widest.
struct PoolColumns {
    current: f32,
    full: f32,
}

impl PoolColumns {
    fn of(ui: &Ui, pools: &[((u32, u32), Color32)]) -> PoolColumns {
        let spec = pool_number_spec();
        let largest = pools
            .iter()
            .map(|&((current, full), _)| current.max(full))
            .max()
            .unwrap_or(0);
        PoolColumns {
            current: spec.galley(ui, &largest.to_string()).size().x,
            full: spec.galley(ui, &format!("/{largest}")).size().x,
        }
    }

    fn width(&self) -> f32 {
        self.current + self.full
    }
}

/// The style a pool's numbers are written in.
fn pool_number_spec() -> text::TextSpec {
    text::numeral_strong(READOUT_SIZE)
}

/// Where the slash of a pool whose numbers end at `right` goes: short of it by the slash and the
/// `full` value after it.
fn slash_ending_at(ui: &Ui, right: f32, (_, full): (u32, u32)) -> f32 {
    right - pool_number_spec().galley(ui, &format!("/{full}")).size().x
}

/// Writes a pool's numbers in `line` around the slash at `slash`: the current value in `color`,
/// which is the number being read, and the full one dim behind it.
fn paint_pool_numbers(
    ui: &Ui,
    line: Rect,
    slash: f32,
    (current, full): (u32, u32),
    color: Color32,
) {
    let spec = pool_number_spec();
    // Each side is given the line's whole width to lay out in: `PoolColumns` has already placed the
    // two of them, so a side measuring exactly what its column holds must not be cut short for it.
    let room = line.width();
    paint_text(
        ui,
        Rect::from_min_max(pos2(slash - room, line.top()), pos2(slash, line.bottom())),
        &spec.clone().with_color(color),
        &current.to_string(),
        Align::RIGHT,
    );
    paint_text(
        ui,
        Rect::from_min_max(pos2(slash, line.top()), pos2(slash + room, line.bottom())),
        &spec.with_color(theme::TEXT_DIM),
        &format!("/{full}"),
        Align::LEFT,
    );
}

/// Draws whose the selection is: a square of their color, then their name.
fn draw_owner(ui: &Ui, rect: Rect, unit: &SelectedUnitView) {
    let swatch = Rect::from_min_size(
        pos2(rect.left(), rect.center().y - OWNER_SWATCH * 0.5),
        Vec2::splat(OWNER_SWATCH),
    );
    // The swatch is what says whose the selection is, and it is read against the colors on the
    // map rather than against the panel, so it is never drawn at less than its own color.
    paint_player_swatch(ui, swatch, unit.owner_color, 1.0);
    paint_text(
        ui,
        Rect::from_min_max(pos2(swatch.right() + OWNER_GAP, rect.top()), rect.max),
        &text::player_name(OWNER_NAME_SIZE).with_color(theme::TEXT_SECONDARY),
        &unit.owner_name,
        Align::LEFT,
    );
}

/// Draws a count of the subject's, under `label`, against the right end of `row`, level with its
/// middle. Returns how wide the two are together.
fn draw_tally(ui: &Ui, row: Rect, label: &str, count: u32) -> f32 {
    let line = centred(row, TALLY_ROW);
    // The label is set against its number at the number's own width rather than in a column of its
    // own: a column wide enough for any count would leave a short one stranded from its label.
    let count = count.to_string();
    let count_width = text::numeral(TALLY_SIZE).galley(ui, &count).size().x;
    paint_text(ui, line, &text::numeral(TALLY_SIZE), &count, Align::RIGHT);
    paint_text(
        ui,
        Rect::from_min_max(
            line.min,
            pos2(line.right() - count_width - TALLY_LABEL_GAP, line.bottom()),
        ),
        &text::column_label(),
        label,
        Align::RIGHT,
    );
    let label_width = text::column_label().galley(ui, label).size().x;
    count_width + TALLY_LABEL_GAP + label_width
}

/// Where each chip of a row stands, from the left end of `row`: the `upgrades` a unit fights with
/// and then, after a wider gap, its `research`. Returns the two runs' rects, each run cut short at
/// the most of it the row has room for, so a selection the game could not have made still keeps its
/// chips inside the panel.
fn chip_row(row: Rect, upgrades: usize, research: usize) -> (Vec<Rect>, Vec<Rect>) {
    let chip = |left: f32| Rect::from_min_size(pos2(left, row.top()), Vec2::splat(UPGRADE_CHIP));
    let fits = |rect: &Rect| rect.right() <= row.right();
    let upgrades: Vec<Rect> = (0..upgrades.min(MAX_UPGRADES))
        .map(|index| chip(row.left() + index as f32 * (UPGRADE_CHIP + UPGRADE_GAP)))
        .take_while(fits)
        .collect();
    let start = upgrades
        .last()
        .map_or(row.left(), |last| last.right() + RESEARCH_LEAD);
    let research = (0..research)
        .map(|index| chip(start + index as f32 * (UPGRADE_CHIP + UPGRADE_GAP)))
        .take_while(fits)
        .collect();
    (upgrades, research)
}

/// Draws the row of upgrades a unit fights with from the left end of `row`, then what its owner has
/// researched for it, and the card naming the chip under the pointer.
fn draw_chips(ui: &Ui, row: Rect, upgrades: &[UnitUpgradeView], research: &[UnitResearchView]) {
    let (upgrade_rects, research_rects) = chip_row(row, upgrades.len(), research.len());
    let mut hovered = None;
    for (index, (rect, upgrade)) in upgrade_rects.into_iter().zip(upgrades).enumerate() {
        let response = ui.interact(rect, ui.id().with(("upgrade_chip", index)), Sense::hover());
        draw_upgrade_chip(ui, rect, upgrade, response.hovered());
        if let Some(pointer) = response.hover_pos() {
            hovered = Some((pointer, Chip::Upgrade(upgrade)));
        }
    }
    for (index, (rect, research)) in research_rects.into_iter().zip(research).enumerate() {
        let response = ui.interact(rect, ui.id().with(("research_chip", index)), Sense::hover());
        paint_chip(ui, rect, research.icon, response.hovered());
        if let Some(pointer) = response.hover_pos() {
            hovered = Some((pointer, Chip::Research(research)));
        }
    }
    match hovered {
        Some((pointer, Chip::Upgrade(upgrade))) => draw_upgrade_hint(ui, pointer, upgrade),
        Some((pointer, Chip::Research(research))) => draw_research_hint(ui, pointer, research),
        None => {}
    }
}

/// One chip of a unit's row, for the card under the pointer to name.
enum Chip<'a> {
    Upgrade(&'a UnitUpgradeView),
    Research(&'a UnitResearchView),
}

/// Paints a chip's plate and its icon, the plate's edge brought up while the pointer is over it.
fn paint_chip(ui: &Ui, rect: Rect, icon: ProductionIcon, hovered: bool) {
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter()
        .rect_filled(rect, corner_radius, theme::alpha(GREY_BLUE20, 0.70));
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(
            theme::HAIRLINE,
            theme::alpha(BLUE80, if hovered { 0.45 } else { 0.10 }),
        ),
        StrokeKind::Inside,
    ));
    let icon_rect = rect.shrink(theme::HAIRLINE);
    match icon.texture {
        Some(texture) => {
            icon.paint(ui.painter(), texture, icon_rect, Color32::WHITE);
        }
        None => paint_text(
            ui,
            icon_rect,
            &text::body(UPGRADE_CODE_SIZE, text::BodyWeight::Semibold).with_color(theme::TEXT_DIM),
            &unit_codes::code_or_index(icon.index),
            Align::Center,
        ),
    }
}

/// Draws one upgrade chip: the upgrade's icon, and the level it has reached on a plate in the
/// corner.
fn draw_upgrade_chip(ui: &Ui, rect: Rect, upgrade: &UnitUpgradeView, hovered: bool) {
    paint_chip(ui, rect, upgrade.icon, hovered);

    let galley =
        text::body(LEVEL_SIZE, text::BodyWeight::Semibold).galley(ui, &upgrade.level.to_string());
    // At least as wide as it is tall, so a single digit sits on a square rather than a sliver.
    let plate_size = galley.size() + LEVEL_PAD * 2.0;
    let plate_size = vec2(plate_size.x.max(plate_size.y), plate_size.y);
    let plate = Rect::from_min_size(rect.max - plate_size, plate_size).shrink(theme::HAIRLINE);
    let plate_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter()
        .rect_filled(plate, plate_radius, theme::alpha(BLUE10, 0.92));
    ui.painter().add(Shape::rect_stroke(
        plate,
        plate_radius,
        Stroke::new(theme::HAIRLINE, theme::alpha(BLUE80, 0.25)),
        StrokeKind::Inside,
    ));
    text::paint(ui.painter(), plate.center() - galley.size() * 0.5, galley);
}

/// Names the stat-row item under the pointer, then its armor, shield armor, or weapon damage, with
/// the unit's size or the kind of damage under it.
///
/// A weapon is named only where the upgrade improves two of them, which is the one time a damage
/// figure needs saying which weapon it is for.
fn draw_upgrade_hint(ui: &Ui, pointer: Pos2, upgrade: &UnitUpgradeView) {
    let detail = |ui: &mut Ui, line: &str| {
        ui.label(
            text::body(12.0, text::BodyWeight::Regular)
                .with_color(theme::TEXT_SECONDARY)
                .job(line),
        );
    };
    let typed = |ui: &mut Ui, line: &str, color: Option<Color32>| {
        ui.label(
            text::body(12.0, text::BodyWeight::Medium)
                .with_color(color.unwrap_or(theme::TEXT_PRIMARY))
                .job(line),
        );
    };
    widgets::tooltip(ui.ctx(), Id::new("sb_upgrade_chip_hint"), pointer, |ui| {
        ui.spacing_mut().item_spacing = vec2(0.0, theme::SPACE_XS);
        if let Some(name) = &upgrade.name {
            ui.label(text::body(13.0, text::BodyWeight::Medium).job(name));
        }
        match &upgrade.effect {
            UpgradeEffect::Armor { base, bonus, size } => {
                detail(
                    ui,
                    &tr!(
                        "observer.upgradeArmor",
                        "Armor: {{value}}",
                        value = upgraded_value(*base, *bonus, 1)
                    ),
                );
                if let Some(size) = size {
                    typed(ui, &size.label(), size.color());
                }
            }
            UpgradeEffect::Shields => detail(
                ui,
                &tr!(
                    "observer.upgradeShields",
                    "Shields: {{value}}",
                    value = upgraded_value(0, u32::from(upgrade.level), 1)
                ),
            ),
            UpgradeEffect::Count {
                damage,
                bonus,
                kind,
            } => {
                detail(
                    ui,
                    &tr!(
                        "observer.upgradeDamage",
                        "Damage: {{value}}",
                        value = upgraded_value(*damage, *bonus, 1)
                    ),
                );
                if let Some(kind) = kind {
                    typed(ui, &kind.label(), kind.color());
                }
            }
            UpgradeEffect::Damage(weapons) => {
                for weapon in weapons {
                    if weapons.len() > 1
                        && let Some(name) = &weapon.name
                    {
                        ui.label(
                            text::body(12.0, text::BodyWeight::Medium)
                                .with_color(theme::TEXT_DIM)
                                .job(name),
                        );
                    }
                    detail(
                        ui,
                        &tr!(
                            "observer.upgradeDamage",
                            "Damage: {{value}}",
                            value = upgraded_value(weapon.base, weapon.bonus, weapon.hits)
                        ),
                    );
                    if let Some(kind) = weapon.kind {
                        typed(ui, &kind.label(), kind.color());
                    }
                }
            }
        }
    });
}

/// Names the research chip under the pointer. A host that cannot name it gets no card, since a card
/// with nothing in it says nothing the icon did not.
fn draw_research_hint(ui: &Ui, pointer: Pos2, research: &UnitResearchView) {
    let Some(name) = &research.name else {
        return;
    };
    widgets::tooltip(ui.ctx(), Id::new("sb_research_chip_hint"), pointer, |ui| {
        ui.label(text::body(13.0, text::BodyWeight::Medium).job(name));
    });
}

/// Writes the base stat, its upgrade bonus where present, and the number of hits per attack.
fn upgraded_value(base: u32, bonus: u32, hits: u32) -> String {
    let mut value = base.to_string();
    if bonus > 0 {
        value.push_str(&format!("+{bonus}"));
    }
    if hits > 1 {
        value.push_str(&format!(" \u{d7}{hits}"));
    }
    value
}

/// Draws what the subject is making the way the console draws its queue: a building training units
/// gets the queue's row of slots, the first being what is worked on and the rest what waits behind
/// it, with what the first one is and how far along it is under the row. Anything else is one thing
/// worked through alone, and gets its one slot with those beside it.
///
/// A subject that is itself what is being made, a building going up or an archon forming, is
/// already named and drawn at the head of the panel, so it gets no slot and no name a second time:
/// only how far along it is, under a label saying what that bar is.
///
/// A queue keeps the row of upgrades under it, so the name and the bar under the queue are set
/// close together, in the room left between the two.
fn draw_production(ui: &Ui, rect: Rect, production: &ProductionProgressView) {
    let progress = production.progress.clamp(0.0, 1.0);
    if let Some(subject) = production.subject {
        let label = match subject {
            SubjectProgress::Construction => {
                tr!("observer.underConstruction", "Under construction")
            }
            SubjectProgress::Summoning => tr!("observer.summoning", "Summoning"),
        };
        draw_progress(
            ui,
            Rect::from_min_size(
                rect.left_top(),
                vec2(QUEUE_WIDTH + PERCENT_GAP + PERCENT_WIDTH, PROGRESS_HEIGHT),
            ),
            Some(&label),
            progress,
        );
        return;
    }
    let first = Rect::from_min_size(rect.left_top(), vec2(QUEUE_SLOT, QUEUE_SLOT));
    paint_tile(ui, first, Some(theme::ACCENT), 1.0);
    paint_icon(ui, first, production.icon, QUEUE_CODE_SIZE, 1.0);
    let block = match &production.queue {
        Some(queue) => {
            for index in 1..QUEUE_SLOTS {
                let slot = first.translate(vec2(index as f32 * (QUEUE_SLOT + QUEUE_GAP), 0.0));
                match queue.get(index - 1) {
                    Some(icon) => {
                        paint_tile(ui, slot, None, 1.0);
                        paint_icon(ui, slot, *icon, QUEUE_CODE_SIZE, 1.0);
                    }
                    None => paint_tile(ui, slot, None, EMPTY_ALPHA),
                }
            }
            Rect::from_min_size(
                pos2(rect.left(), first.bottom() + QUEUE_PROGRESS_LEAD),
                vec2(
                    QUEUE_WIDTH + PERCENT_GAP + PERCENT_WIDTH,
                    QUEUE_PROGRESS_HEIGHT,
                ),
            )
        }
        None => Rect::from_min_size(
            pos2(
                first.right() + QUEUE_GAP,
                first.center().y - PROGRESS_HEIGHT * 0.5,
            ),
            vec2(
                QUEUE_WIDTH - QUEUE_SLOT - QUEUE_GAP + PERCENT_GAP + PERCENT_WIDTH,
                PROGRESS_HEIGHT,
            ),
        ),
    };
    draw_progress(ui, block, production.name.as_deref(), progress);
}

/// Draws a progress line in `block`: `name` saying what is on the way, then the bar of how far
/// along it is with the percentage after it.
fn draw_progress(ui: &Ui, block: Rect, name: Option<&str>, progress: f32) {
    if let Some(name) = name {
        paint_text(
            ui,
            Rect::from_min_size(block.left_top(), vec2(block.width(), PROGRESS_NAME_ROW)),
            &text::body(PROGRESS_NAME_SIZE, text::BodyWeight::Medium)
                .with_color(theme::TEXT_SECONDARY),
            name,
            Align::LEFT,
        );
    }
    let line = Rect::from_min_max(pos2(block.left(), block.bottom() - PROGRESS_ROW), block.max);
    let track = centred(
        Rect::from_min_max(
            line.left_top(),
            pos2(line.right() - PERCENT_WIDTH - PERCENT_GAP, line.bottom()),
        ),
        PROGRESS_TRACK,
    );
    paint_track(ui, track, progress, theme::ACCENT);
    paint_text(
        ui,
        Rect::from_min_max(pos2(line.right() - PERCENT_WIDTH, line.top()), line.max),
        &text::numeral(PERCENT_SIZE),
        &format!("{}%", (progress * 100.0).round() as u32),
        Align::RIGHT,
    );
}

/// Draws the units a transport or a bunker is carrying in the cargo grid, each as big as the room it
/// takes up, with how much of it is left.
///
/// Only the units that are actually in there: cells padded out to eight would say a full bunker was
/// half empty.
fn draw_cargo(ui: &Ui, grid: Rect, cargo: &[CarriedUnitView]) {
    let rooms: Vec<u32> = cargo.iter().map(|carried| carried.room).collect();
    for (index, place) in place_cargo(&rooms) {
        paint_small_tile(
            ui,
            place.tile(grid),
            &cargo[index].unit,
            QUEUE_CODE_SIZE,
            CARGO_BARS,
        );
    }
}

/// Where a carried unit goes in the cargo grid: the cell it starts in, and how many columns and rows
/// it takes.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
struct CargoPlace {
    column: usize,
    row: usize,
    columns: usize,
    rows: usize,
}

impl CargoPlace {
    /// Its tile in `grid`. A tile of two rows also takes the bars of the first row and the gap under
    /// them, which leaves its own bars level with the second row's.
    fn tile(self, grid: Rect) -> Rect {
        let row_step = tile_row(CARGO_CELL_HEIGHT) + GRID_ROW_GAP;
        let (columns, rows) = (self.columns as f32, self.rows as f32);
        Rect::from_min_size(
            pos2(
                grid.left() + self.column as f32 * (CARGO_CELL_WIDTH + CARGO_GAP),
                grid.top() + self.row as f32 * row_step,
            ),
            vec2(
                CARGO_CELL_WIDTH * columns + CARGO_GAP * (columns - 1.0),
                CARGO_CELL_HEIGHT + row_step * (rows - 1.0),
            ),
        )
    }
}

/// Places units taking up `rooms` in the cargo grid the way the console does, as each unit's index
/// in `rooms` and its place: biggest first, in the order the game holds them within a size, each
/// taking the next cells going column by column.
///
/// The game holds units in the order they were picked up, a new one taking the lowest slot left free
/// by anything since dropped. So a unit only moves when what goes ahead of it changes: something
/// bigger coming on board, something ahead of it leaving, or a new unit taking a slot freed ahead of
/// it. Biggest first also means every column is whole before a smaller unit starts one, so whatever
/// fits in the room left has a place.
///
/// The console only draws units of exactly these sizes, which are the only ones the game has.
fn place_cargo(rooms: &[u32]) -> Vec<(usize, CargoPlace)> {
    let mut places = Vec::with_capacity(rooms.len());
    let mut next_cell = 0;
    for size in [4, 2, 1] {
        for (index, _) in rooms.iter().enumerate().filter(|&(_, &room)| room == size) {
            places.push((
                index,
                CargoPlace {
                    column: next_cell / CARGO_ROWS,
                    row: next_cell % CARGO_ROWS,
                    columns: if size == 4 { 2 } else { 1 },
                    rows: if size == 1 { 1 } else { CARGO_ROWS },
                },
            ));
            next_cell += size as usize;
        }
    }
    places
}

/// The bars under a small tile: how thick they are, whether a unit's energy has one, and how far
/// apart they stand, which is a clear gap: a stream's video keeps color at half the resolution of
/// brightness, and two bars a pixel apart blur into one striped bar there.
#[derive(Copy, Clone)]
struct TileBars {
    thickness: f32,
    gap: f32,
    energy: bool,
}

/// What `bars` read out of `unit`, top to bottom, each as how full it is and its color: its shields,
/// then its hit points alone, the shields having a bar of their own, then its energy.
fn tile_bars(unit: &SelectedUnitView, bars: TileBars) -> Vec<(f32, Color32)> {
    // A deeper blue than the shields' number: the health bar's greens are as bright as that
    // number's blue, and a stream that blurs color is left only brightness to tell them by.
    let shields = unit.shields.map(|pool| (pool_fraction(pool), BLUE60));
    let hit_points = unit.hit_points.map(|_| {
        let health = hit_point_fraction(unit);
        (health, health_tint(health))
    });
    let energy = unit
        .energy
        .filter(|_| bars.energy)
        .map(|pool| (pool_fraction(pool), PURPLE70));
    [shields, hit_points, energy]
        .into_iter()
        .flatten()
        .collect()
}

/// Paints one unit as a small tile with bars of what it has left under it, which is how the console
/// draws every unit that is one of several. A unit that is morphing is drawn as what it is turning
/// into, with a badge of what it is for now (see [`paint_morph_badge`]).
fn paint_small_tile(ui: &Ui, tile: Rect, unit: &SelectedUnitView, code_size: f32, bars: TileBars) {
    match morph_target(unit) {
        Some(target) => {
            paint_unit_tile_as(ui, tile, unit, target, None, code_size);
            paint_morph_badge(ui, tile, unit.icon);
        }
        None => paint_unit_tile(ui, tile, unit, None, code_size),
    }
    let mut top = tile.bottom();
    for (fill, color) in tile_bars(unit, bars) {
        let bar = Rect::from_min_size(
            pos2(tile.left(), top + bars.gap),
            vec2(tile.width(), bars.thickness),
        );
        paint_track(ui, bar, fill, color);
        top = bar.bottom();
    }
}

/// Paints a tile's chrome, outlined in `edge` where the tile has something to say through its edge
/// and in the panel's own quiet stroke where it has not.
fn paint_tile(ui: &Ui, rect: Rect, edge: Option<Color32>, alpha: f32) {
    let corner_radius = theme::radius(theme::RADIUS_CHIP);
    ui.painter().rect_filled(
        rect,
        corner_radius,
        theme::alpha(GREY_BLUE10, 0.85).gamma_multiply(alpha),
    );
    let edge = match edge {
        Some(edge) => edge.gamma_multiply(0.85),
        None => theme::alpha(BLUE80, 0.20),
    };
    ui.painter().add(Shape::rect_stroke(
        rect,
        corner_radius,
        Stroke::new(theme::HAIRLINE, edge.gamma_multiply(alpha)),
        StrokeKind::Inside,
    ));
}

/// Paints a unit's tile: its chrome, outlined in `edge` where the tile has something to say through
/// its edge, and its icon, with the mark of a lasting spell on it in the top right corner.
///
/// A hallucination's icon is faded and its edge dashed, which is what says the unit is not real
/// before anything else is read about it.
fn paint_unit_tile(
    ui: &Ui,
    tile: Rect,
    unit: &SelectedUnitView,
    edge: Option<Color32>,
    code_size: f32,
) {
    paint_unit_tile_as(ui, tile, unit, unit.icon, edge, code_size);
}

/// Paints a unit's tile as [`paint_unit_tile`] does, with `icon` in place of the unit's own.
fn paint_unit_tile_as(
    ui: &Ui,
    tile: Rect,
    unit: &SelectedUnitView,
    icon: ProductionIcon,
    edge: Option<Color32>,
    code_size: f32,
) {
    if unit.hallucination {
        // The dashes stand in for the edge, which would otherwise join them up.
        paint_tile(ui, tile, Some(Color32::TRANSPARENT), 1.0);
        paint_dashed_edge(ui, tile);
        paint_icon(ui, tile, icon, code_size, HALLUCINATION_ALPHA);
    } else {
        paint_tile(ui, tile, edge, 1.0);
        paint_icon(ui, tile, icon, code_size, 1.0);
    }
    paint_spell_marks(ui, tile, unit);
}

/// Edges `tile` in dashes, which is how a hallucination's tile is set apart from a real unit's.
fn paint_dashed_edge(ui: &Ui, tile: Rect) {
    let edge = tile.shrink(theme::HAIRLINE * 0.5);
    ui.painter().extend(Shape::dashed_line(
        &[
            edge.left_top(),
            edge.right_top(),
            edge.right_bottom(),
            edge.left_bottom(),
            edge.left_top(),
        ],
        Stroke::new(
            theme::HAIRLINE,
            theme::TEXT_PRIMARY.gamma_multiply(HALLUCINATION_EDGE_ALPHA),
        ),
        HALLUCINATION_DASH,
        HALLUCINATION_DASH_GAP,
    ));
}

/// Paints the marks of the lasting spells on `unit` along the top of `tile`, from its right corner:
/// a parasite as a dark eye on a solid disc, then blindness as the eye struck through, in the disc's
/// color on a dark disc ringed in it. Both in the green the console names the two in.
///
/// The parasite's mark is the loud one, being what hands a player sight they would not have. The two
/// differ in what is light and what is dark as well as in the stroke through the eye, which is what
/// tells them apart at a glance where the glyphs are only a few pixels across.
///
/// The spells' command icons are thin lines on a dark square, which do not read at the size a tile's
/// corner leaves room for, so each spell is drawn as a glyph of what it does to the unit.
fn paint_spell_marks(ui: &Ui, tile: Rect, unit: &SelectedUnitView) {
    let size = (tile.width() * SPELL_MARK_SHARE).clamp(SPELL_MARK_MIN, SPELL_MARK_MAX);
    let painter = ui.painter();
    let mut right = tile.right() - SPELL_MARK_INSET;
    let center_y = tile.top() + SPELL_MARK_INSET + size * 0.5;
    if unit.parasited {
        let center = pos2(right - size * 0.5, center_y);
        painter.circle_filled(center, size * 0.5, SPELL_MARK_COLOR);
        paint_eye(
            painter,
            center,
            size * SPELL_GLYPH_SHARE,
            GREY_BLUE10,
            SPELL_MARK_COLOR,
            false,
        );
        right -= size + SPELL_MARK_GAP;
    }
    if unit.blind {
        let center = pos2(right - size * 0.5, center_y);
        let ground = theme::alpha(GREY_BLUE10, 0.92);
        painter.circle_filled(center, size * 0.5, ground);
        painter.circle_stroke(
            center,
            size * 0.5 - theme::HAIRLINE * 0.5,
            Stroke::new(theme::HAIRLINE, SPELL_MARK_COLOR),
        );
        paint_eye(
            painter,
            center,
            size * SPELL_GLYPH_SHARE,
            SPELL_MARK_COLOR,
            ground,
            true,
        );
    }
}

/// What `unit` is turning into, as the icon of it, or `None` for a unit that is not morphing.
///
/// A morph is the one kind of production with no queue and a subject of its own to turn into: a
/// carrier or a reaver building fighters has a queue, and a building going up or an archon forming
/// is making itself rather than something else.
fn morph_target(unit: &SelectedUnitView) -> Option<ProductionIcon> {
    unit.production
        .as_ref()
        .filter(|production| production.queue.is_none() && production.subject.is_none())
        .map(|production| production.icon)
}

/// Paints `icon`, the egg or cocoon a morphing unit is for now, as a badge in the bottom right
/// corner of its `tile`: on a dark ground with a hairline edge, which parts it from the icon of
/// what the unit is turning into under it. The badge is what tells such a tile from one of a unit
/// that has already hatched.
fn paint_morph_badge(ui: &Ui, tile: Rect, icon: ProductionIcon) {
    let size = (tile.width() * MORPH_BADGE_SHARE).clamp(MORPH_BADGE_MIN, MORPH_BADGE_MAX);
    let badge = Rect::from_min_size(
        pos2(
            tile.right() - MORPH_BADGE_INSET - size,
            tile.bottom() - MORPH_BADGE_INSET - size,
        ),
        vec2(size, size),
    );
    let corner_radius = theme::radius(theme::RADIUS_TIGHT);
    ui.painter().rect_filled(
        badge,
        corner_radius,
        theme::alpha(GREY_BLUE10, MORPH_BADGE_GROUND_ALPHA),
    );
    ui.painter().add(Shape::rect_stroke(
        badge,
        corner_radius,
        Stroke::new(
            theme::HAIRLINE,
            theme::alpha(BLUE80, MORPH_BADGE_EDGE_ALPHA),
        ),
        StrokeKind::Inside,
    ));
    // paint_icon sets its art in from the rect it is given by a tile's padding, which is more than
    // a badge has room for, so the rect is grown by the difference.
    paint_icon(
        ui,
        badge.expand(theme::SPACE_XS - MORPH_BADGE_PADDING),
        icon,
        MORPH_BADGE_CODE_SIZE,
        1.0,
    );
}

/// Paints an eye `width` across centered on `center` in `color`, struck through where `struck`, the
/// stroke parted from the eye by a band of `ground`, the color it is painted on.
fn paint_eye(
    painter: &egui::Painter,
    center: Pos2,
    width: f32,
    color: Color32,
    ground: Color32,
    struck: bool,
) {
    // An almond of two parabolas meeting at the corners of the eye.
    const STEPS: usize = 12;
    let half_width = width * 0.5;
    let half_height = width * 0.3;
    let stroke = Stroke::new((width * 0.12).max(1.0), color);
    let lid = |step: usize, sign: f32| {
        let x = -half_width + width * step as f32 / STEPS as f32;
        let along = x / half_width;
        pos2(
            center.x + x,
            center.y + sign * half_height * (1.0 - along * along),
        )
    };
    let mut outline: Vec<Pos2> = (0..=STEPS).map(|step| lid(step, -1.0)).collect();
    outline.extend((1..STEPS).rev().map(|step| lid(step, 1.0)));
    painter.add(Shape::closed_line(outline, stroke));
    painter.circle_filled(center, half_height * 0.62, color);
    if struck {
        let reach = Vec2::splat(half_width * 0.85);
        painter.line_segment(
            [center - reach, center + reach],
            Stroke::new(stroke.width * 3.0, ground),
        );
        painter.line_segment([center - reach, center + reach], stroke);
    }
}

/// Paints what a tile carries at `alpha` of itself: the game's own icon where the host has the
/// atlas for it, and the short code of what it is where it has not.
fn paint_icon(ui: &Ui, rect: Rect, icon: ProductionIcon, code_size: f32, alpha: f32) {
    match icon.texture {
        Some(texture) => {
            icon.paint(
                ui.painter(),
                texture,
                rect.shrink(theme::SPACE_XS),
                Color32::WHITE.gamma_multiply(alpha),
            );
        }
        None => paint_text(
            ui,
            rect,
            &text::body(code_size, text::BodyWeight::Semibold)
                .with_color(theme::TEXT_SECONDARY.gamma_multiply(alpha)),
            &unit_codes::code_or_index(icon.index),
            Align::Center,
        ),
    }
}

/// The color the game tints a wireframe at this much health: green while the unit is barely hurt,
/// yellow once a third of it is gone, red once two thirds are.
fn health_tint(fraction: f32) -> Color32 {
    if fraction >= 2.0 / 3.0 {
        theme::TEXT_POSITIVE
    } else if fraction >= 1.0 / 3.0 {
        theme::TEXT_WARNING
    } else {
        theme::TEXT_NEGATIVE
    }
}

#[cfg(test)]
mod tests {
    use egui::{Event, Modifiers, PointerButton, RawInput};

    use super::*;

    fn carried(
        hit_points: (u32, u32),
        shields: Option<(u32, u32)>,
        index: u16,
        room: u32,
    ) -> CarriedUnitView {
        CarriedUnitView {
            unit: unit(hit_points, shields, index),
            room,
        }
    }

    fn unit(hit_points: (u32, u32), shields: Option<(u32, u32)>, index: u16) -> SelectedUnitView {
        SelectedUnitView {
            icon: ProductionIcon {
                texture: None,
                index,
                size: None,
                margin: 0.0,
                wireframe: None,
            },
            name: None,
            owner_color: Color32::WHITE,
            owner_name: String::new(),
            owner: None,
            hit_points: Some(hit_points),
            shields,
            energy: None,
            kills: Some(0),
            status: None,
            hallucination: false,
            parasited: false,
            blind: false,
            building: false,
            resources: None,
            stacked: None,
            production: None,
            cargo: Vec::new(),
            upgrades: Vec::new(),
            research: Vec::new(),
        }
    }

    fn selection(units: Vec<SelectedUnitView>) -> SelectionView {
        SelectionView { units }
    }

    #[test]
    fn the_columns_fill_the_panels_own_width() {
        assert_eq!(
            crate::kit::tiers::panel_content_width(PANEL_WIDTH),
            CONTENT_WIDTH
        );
        assert_eq!(TEXT_LEFT + TEXT_WIDTH, CONTENT_WIDTH);
    }

    #[test]
    fn a_grid_bar_is_read_for_every_pool_and_a_cargo_bar_for_all_but_energy() {
        let mut templar = unit((20, 40), Some((10, 40)), 0x43);
        templar.energy = Some((50, 200));
        let colors = |bars| {
            tile_bars(&templar, bars)
                .into_iter()
                .map(|(_, color)| color)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            colors(GRID_BARS),
            vec![BLUE60, health_tint(0.5), PURPLE70],
            "shields, then hit points, then energy"
        );
        assert_eq!(colors(CARGO_BARS), vec![BLUE60, health_tint(0.5)]);

        let fills = tile_bars(&templar, GRID_BARS)
            .into_iter()
            .map(|(fill, _)| fill)
            .collect::<Vec<_>>();
        assert_eq!(fills, vec![0.25, 0.5, 0.25]);

        // A pool the game keeps nothing in reads as whole, and a marine has only the one bar.
        let mut empty = unit((40, 40), None, 0x00);
        empty.energy = Some((0, 0));
        assert_eq!(tile_bars(&empty, GRID_BARS)[1].0, 1.0);
        assert_eq!(tile_bars(&unit((40, 40), None, 0x00), GRID_BARS).len(), 1);
    }

    /// A context with the overlay's faces installed, handed to `read` inside a frame.
    fn with_fonts(read: impl FnOnce(&Ui)) {
        let ctx = Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        let mut read = Some(read);
        ctx.run_ui(egui::RawInput::default(), |ui| {
            if let Some(read) = read.take() {
                read(ui);
            }
        })
        .textures_delta
        .clear();
    }

    #[test]
    fn pool_columns_come_from_the_full_values_so_a_ticking_value_leaves_them_alone() {
        with_fonts(|ui| {
            let pools = |hit_points| {
                [
                    ((hit_points, 200), theme::TEXT_POSITIVE),
                    ((40, 40), BLUE80),
                ]
            };
            let whole = PoolColumns::of(ui, &pools(200));
            let hurt = PoolColumns::of(ui, &pools(7));
            assert_eq!(whole.current, hurt.current);
            assert_eq!(whole.full, hurt.full);
        });
    }

    #[test]
    fn a_buildings_numbers_fit_the_column_under_it() {
        with_fonts(|ui| {
            // Five digits: a building in a melee game has four at most, and a map that sets its own
            // units' pools can give one more.
            let columns = PoolColumns::of(ui, &[((99999, 99999), theme::TEXT_POSITIVE)]);
            assert!(columns.width() <= SUBJECT_COLUMN, "{}", columns.width());
        });
    }

    #[test]
    fn a_current_value_past_its_full_one_keeps_to_its_column() {
        with_fonts(|ui| {
            let color = theme::TEXT_POSITIVE;
            let past = PoolColumns::of(ui, &[((6553, 135), color)]);
            let thousands = PoolColumns::of(ui, &[((6553, 6553), color)]);
            assert_eq!(past.current, thousands.current);
        });
    }

    #[test]
    fn a_pool_with_no_room_reads_as_full_and_none_reads_past_full() {
        assert_eq!(pool_fraction((0, 0)), 1.0);
        assert_eq!(pool_fraction((5, 0)), 1.0);
        assert_eq!(pool_fraction((1, 4)), 0.25);
        assert_eq!(pool_fraction((6553, 135)), 1.0);
    }

    #[test]
    fn a_wireframe_turns_yellow_at_two_thirds_and_red_at_a_third() {
        assert_eq!(health_tint(1.0), theme::TEXT_POSITIVE);
        assert_eq!(health_tint(2.0 / 3.0), theme::TEXT_POSITIVE);
        assert_eq!(health_tint(0.66), theme::TEXT_WARNING);
        assert_eq!(health_tint(1.0 / 3.0), theme::TEXT_WARNING);
        assert_eq!(health_tint(0.33), theme::TEXT_NEGATIVE);
        assert_eq!(health_tint(0.0), theme::TEXT_NEGATIVE);
    }

    #[test]
    fn shields_count_towards_what_keeps_a_unit_alive() {
        // A dragoon with its shields stripped is half gone, whatever its hit points say.
        let stripped = unit((100, 100), Some((0, 100)), 0x42);
        assert_eq!(stripped.health_fraction(), 0.5);
        assert_eq!(health_tint(stripped.health_fraction()), theme::TEXT_WARNING);

        let whole = unit((100, 100), Some((100, 100)), 0x42);
        assert_eq!(whole.health_fraction(), 1.0);

        // A unit the game keeps no health for reads as whole rather than as about to die.
        assert_eq!(unit((0, 0), None, 0x42).health_fraction(), 1.0);
    }

    #[test]
    fn what_is_selected_decides_what_the_panel_reads_as() {
        assert_eq!(selection(Vec::new()).case(), SelectionCase::Empty);
        assert_eq!(
            selection(vec![unit((100, 100), None, 0x41)]).case(),
            SelectionCase::Unit
        );
        let mut barracks = unit((1000, 1000), None, 0x6F);
        barracks.building = true;
        assert_eq!(selection(vec![barracks]).case(), SelectionCase::Building);
        assert_eq!(
            selection(vec![
                unit((100, 100), None, 0x41),
                unit((100, 100), None, 0x41),
            ])
            .case(),
            SelectionCase::Many
        );

        let mut transport = unit((150, 150), None, 0x7D);
        transport.cargo = vec![carried((40, 40), None, 0x00, 1)];
        assert_eq!(selection(vec![transport]).case(), SelectionCase::Loaded);

        let mut factory = unit((1250, 1250), None, 0x6B);
        factory.building = true;
        factory.production = Some(ProductionProgressView {
            icon: ProductionIcon {
                texture: None,
                index: 0x1E,
                size: None,
                margin: 0.0,
                wireframe: None,
            },
            name: None,
            progress: 0.5,
            queue: Some(Vec::new()),
            subject: None,
        });
        // What is being made is read before what is being carried, for the thing doing both.
        factory.cargo = vec![carried((40, 40), None, 0x00, 1)];
        assert_eq!(selection(vec![factory]).case(), SelectionCase::Producing);
    }

    #[test]
    fn only_a_unit_turning_into_another_has_a_morph_target() {
        let making = |queue, subject| {
            let mut unit = unit((200, 200), None, 0x24);
            unit.production = Some(ProductionProgressView {
                icon: ProductionIcon {
                    index: 0x25,
                    ..unit.icon
                },
                name: None,
                progress: 0.5,
                queue,
                subject,
            });
            unit
        };

        let egg = making(None, None);
        assert_eq!(morph_target(&egg).map(|icon| icon.index), Some(0x25));

        let carrier = making(Some(Vec::new()), None);
        assert_eq!(morph_target(&carrier), None, "fighters are not a morph");
        let reaver = making(Some(vec![egg.icon]), None);
        assert_eq!(morph_target(&reaver), None, "a queued build is not a morph");

        for subject in [SubjectProgress::Construction, SubjectProgress::Summoning] {
            let forming = making(None, Some(subject));
            assert_eq!(morph_target(&forming), None, "{subject:?} makes itself");
        }

        assert_eq!(morph_target(&unit((40, 40), None, 0x25)), None);
    }

    #[test]
    fn kills_are_read_out_wherever_the_host_counts_them() {
        let body = Rect::from_min_size(pos2(0.0, 0.0), vec2(CONTENT_WIDTH, BODY_HEIGHT));
        let subject_texts = |subject: &SelectedUnitView, case: SelectionCase| {
            rendered_texts(|ui| {
                draw_subject(ui, body, subject, case);
            })
        };
        let has_kills = |drawn: &[(String, f32)]| {
            drawn
                .iter()
                .any(|(text, _)| text.eq_ignore_ascii_case("Kills"))
        };
        let has_count =
            |drawn: &[(String, f32)], count: &str| drawn.iter().any(|(text, _)| text == count);
        let queue = |index| {
            Some(ProductionProgressView {
                icon: unit((1, 1), None, index).icon,
                name: None,
                progress: 0.5,
                queue: Some(Vec::new()),
                subject: None,
            })
        };

        // A carrier building interceptors keeps the kills it has when idle.
        let mut carrier = unit((300, 300), Some((150, 150)), 0x48);
        carrier.kills = Some(17);
        carrier.production = queue(0x49);
        let drawn = subject_texts(&carrier, SelectionCase::Producing);
        assert!(has_kills(&drawn) && has_count(&drawn, "17"));

        // A cannon reads out the kills the game counted for it.
        let mut cannon = unit((100, 100), Some((100, 100)), 0xA2);
        cannon.building = true;
        cannon.kills = Some(5);
        let drawn = subject_texts(&cannon, SelectionCase::Building);
        assert!(has_kills(&drawn) && has_count(&drawn, "5"));

        // A building that cannot attack has none to read out, training or not, and not even a zero.
        let mut gateway = unit((500, 500), Some((500, 500)), 0xA0);
        gateway.building = true;
        gateway.kills = None;
        assert!(!has_kills(&subject_texts(
            &gateway,
            SelectionCase::Building
        )));
        gateway.production = queue(0x41);
        assert!(!has_kills(&subject_texts(
            &gateway,
            SelectionCase::Producing
        )));

        // Nor does a transport, empty or loaded.
        let mut shuttle = unit((80, 80), Some((60, 60)), 0x45);
        shuttle.kills = None;
        assert!(!has_kills(&rendered_texts(|ui| {
            draw_unit(ui, body, &shuttle);
        })));
        shuttle.cargo = vec![carried((100, 100), Some((60, 60)), 0x41, 2)];
        assert!(!has_kills(&subject_texts(&shuttle, SelectionCase::Loaded)));
    }

    #[test]
    fn a_queue_keeps_the_row_of_upgrades_under_its_progress_line() {
        let body = Rect::from_min_size(pos2(0.0, 0.0), vec2(CONTENT_WIDTH, BODY_HEIGHT));
        let mut gateway = unit((500, 500), Some((500, 500)), 0xA0);
        gateway.building = true;
        gateway.upgrades = vec![UnitUpgradeView {
            icon: unit((1, 1), None, 0x12a).icon,
            level: 3,
            name: None,
            effect: UpgradeEffect::Shields,
        }];
        // A queue with nothing waiting in it is still a queue's row of slots.
        gateway.production = Some(ProductionProgressView {
            icon: unit((1, 1), None, 0x41).icon,
            name: None,
            progress: 0.5,
            queue: Some(Vec::new()),
            subject: None,
        });
        let drawn = rendered_texts(|ui| {
            draw_subject(ui, body, &gateway, SelectionCase::Producing);
        });
        let top_of = |wanted: &str| {
            drawn
                .iter()
                .find(|(text, _)| text == wanted)
                .map(|&(_, top)| top)
        };
        let row = body.bottom() - UPGRADE_CHIP;
        let percent = top_of("50%").expect("the queue's progress is read out");
        let level = top_of("3").expect("the upgrade's level is read out");
        assert!(percent < row && row <= level);
    }

    #[test]
    fn a_selection_reads_out_what_its_units_killed_between_them() {
        let body = Rect::from_min_size(pos2(0.0, 0.0), vec2(CONTENT_WIDTH, BODY_HEIGHT));
        let grid_texts = |units: &[SelectedUnitView]| {
            rendered_texts(|ui| {
                draw_grid(ui, body, units);
            })
        };
        let with_kills = |kills: Option<u32>| {
            let mut unit = unit((40, 40), None, 0x00);
            unit.kills = kills;
            unit
        };

        // A transport in the selection has no kills to add.
        let drawn = grid_texts(&[with_kills(Some(3)), with_kills(None), with_kills(Some(4))]);
        assert!(
            drawn
                .iter()
                .any(|(text, _)| text.eq_ignore_ascii_case("Kills"))
        );
        assert!(drawn.iter().any(|(text, _)| text == "7"));

        // Each unit's count is a byte in the game, but a selection's add up past what one holds.
        let full: Vec<SelectedUnitView> = (0..12).map(|_| with_kills(Some(255))).collect();
        let drawn = grid_texts(&full);
        assert!(drawn.iter().any(|(text, _)| text == "3060"));

        // Nor do shuttles and observers have any to read out between them.
        let drawn = grid_texts(&[with_kills(None), with_kills(None)]);
        assert!(
            !drawn
                .iter()
                .any(|(text, _)| text.eq_ignore_ascii_case("Kills"))
        );
    }

    fn place(
        index: usize,
        column: usize,
        row: usize,
        columns: usize,
        rows: usize,
    ) -> (usize, CargoPlace) {
        (
            index,
            CargoPlace {
                column,
                row,
                columns,
                rows,
            },
        )
    }

    #[test]
    fn a_carried_unit_takes_a_cell_a_column_or_two_columns_by_its_room() {
        // Eight marines fill the grid a column at a time.
        assert_eq!(
            place_cargo(&[1; 8]),
            [
                place(0, 0, 0, 1, 1),
                place(1, 0, 1, 1, 1),
                place(2, 1, 0, 1, 1),
                place(3, 1, 1, 1, 1),
                place(4, 2, 0, 1, 1),
                place(5, 2, 1, 1, 1),
                place(6, 3, 0, 1, 1),
                place(7, 3, 1, 1, 1),
            ],
        );
        // Four goliaths, and two tanks.
        assert_eq!(
            place_cargo(&[2; 4]),
            [
                place(0, 0, 0, 1, 2),
                place(1, 1, 0, 1, 2),
                place(2, 2, 0, 1, 2),
                place(3, 3, 0, 1, 2),
            ],
        );
        assert_eq!(
            place_cargo(&[4, 4]),
            [place(0, 0, 0, 2, 2), place(1, 2, 0, 2, 2)],
        );
    }

    #[test]
    fn carried_units_go_biggest_first_and_in_the_games_order_within_a_size() {
        // A tank picked up between two goliaths still goes first.
        assert_eq!(
            place_cargo(&[2, 4, 2]),
            [
                place(1, 0, 0, 2, 2),
                place(0, 2, 0, 1, 2),
                place(2, 3, 0, 1, 2),
            ],
        );
        assert_eq!(
            place_cargo(&[1, 2, 1, 4]),
            [
                place(3, 0, 0, 2, 2),
                place(1, 2, 0, 1, 2),
                place(0, 3, 0, 1, 1),
                place(2, 3, 1, 1, 1),
            ],
        );
    }

    #[test]
    fn a_carried_unit_keeps_its_place_when_something_smaller_comes_on_board() {
        assert_eq!(
            place_cargo(&[4, 2]),
            [place(0, 0, 0, 2, 2), place(1, 2, 0, 1, 2)],
        );
        assert_eq!(
            place_cargo(&[4, 2, 1]),
            [
                place(0, 0, 0, 2, 2),
                place(1, 2, 0, 1, 2),
                place(2, 3, 0, 1, 1),
            ],
        );
    }

    /// Every order of carried units whose rooms come to no more than a transport holds.
    fn each_load(room_left: u32, load: &mut Vec<u32>, check: &mut impl FnMut(&[u32])) {
        check(load);
        for room in [1, 2, 4] {
            if room <= room_left {
                load.push(room);
                each_load(room_left - room, load, check);
                load.pop();
            }
        }
    }

    #[test]
    fn every_load_a_transport_can_hold_has_a_place_inside_the_grid() {
        let grid = Rect::from_min_size(Pos2::ZERO, vec2(CARGO_WIDTH, CARGO_HEIGHT));
        let bars = tile_row(CARGO_CELL_HEIGHT) - CARGO_CELL_HEIGHT;
        each_load(8, &mut Vec::new(), &mut |load| {
            let places = place_cargo(load);
            assert_eq!(places.len(), load.len(), "{load:?} lost a unit");
            let tiles: Vec<Rect> = places.iter().map(|(_, place)| place.tile(grid)).collect();
            for (index, tile) in tiles.iter().enumerate() {
                let with_bars = Rect::from_min_max(tile.min, tile.max + vec2(0.0, bars));
                assert!(grid.contains_rect(with_bars), "{load:?}: {with_bars:?}");
                assert!(
                    tiles[index + 1..]
                        .iter()
                        .all(|other| !tile.intersects(*other)),
                    "{load:?} overlaps",
                );
            }
        });
    }

    #[test]
    fn a_full_height_tile_leaves_its_bars_level_with_the_second_rows() {
        let grid = Rect::from_min_size(Pos2::ZERO, vec2(CARGO_WIDTH, CARGO_HEIGHT));
        let column = place(0, 0, 0, 1, 2).1.tile(grid);
        let second_row = place(0, 1, 1, 1, 1).1.tile(grid);
        let two_columns = place(0, 2, 0, 2, 2).1.tile(grid);
        assert_eq!(column.bottom(), second_row.bottom());
        assert_eq!(two_columns.bottom(), second_row.bottom());
        assert_eq!(two_columns.right(), grid.right());
    }

    #[test]
    fn research_follows_the_upgrades_in_the_row_set_apart_from_them() {
        let row = Rect::from_min_size(pos2(100.0, 50.0), vec2(UNIT_TEXT_WIDTH, UPGRADE_CHIP));
        // A scout's four upgrades and two pieces of research, an arbiter's three and three, and a
        // hydralisk's two and four are each the whole of their row.
        for (upgrades, research) in [(4, 2), (3, 3), (2, 4)] {
            let (upgrade_rects, research_rects) = chip_row(row, upgrades, research);
            assert_eq!(
                (upgrade_rects.len(), research_rects.len()),
                (upgrades, research)
            );
            assert_eq!(
                research_rects[0].left() - upgrade_rects.last().unwrap().right(),
                RESEARCH_LEAD
            );
            assert!(research_rects.last().unwrap().right() <= row.right());
        }
        // A unit with nothing to upgrade starts its row with its research.
        let (_, research_rects) = chip_row(row, 0, 3);
        assert_eq!(research_rects[0].left(), row.left());
        // Research past the row's end is left off rather than drawn outside the panel.
        let (_, research_rects) = chip_row(row, 4, 4);
        assert_eq!(research_rects.len(), 2);
    }

    #[test]
    fn a_figure_shows_base_bonus_and_attack_count() {
        assert_eq!(upgraded_value(6, 0, 1), "6");
        assert_eq!(upgraded_value(6, 2, 1), "6+2");
        // A zealot's blades hit twice an attack.
        assert_eq!(upgraded_value(8, 1, 2), "8+1 \u{d7}2");
        assert_eq!(upgraded_value(6, 0, 8), "6 \u{d7}8");
        assert_eq!(upgraded_value(6, 3, 8), "6+3 \u{d7}8");
    }

    fn rendered_upgrade_texts(upgrade: &UnitUpgradeView) -> Vec<(String, f32)> {
        rendered_texts(|ui| {
            let chip = Rect::from_min_size(pos2(10.0, 10.0), Vec2::splat(UPGRADE_CHIP));
            draw_upgrade_chip(ui, chip, upgrade, true);
            draw_upgrade_hint(ui, chip.center(), upgrade);
        })
    }

    /// Every piece of text `draw` paints, with how far down it is, once the fonts have settled.
    fn rendered_texts(draw: impl Fn(&Ui)) -> Vec<(String, f32)> {
        fn texts(shape: &Shape, out: &mut Vec<(String, f32)>) {
            match shape {
                Shape::Text(text) => out.push((text.galley.text().to_string(), text.pos.y)),
                Shape::Vec(shapes) => shapes.iter().for_each(|shape| texts(shape, out)),
                _ => {}
            }
        }

        let ctx = Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        let mut drawn = Vec::new();
        for _ in 0..2 {
            let mut output = ctx.run_ui(egui::RawInput::default(), |ui| draw(ui));
            drawn.clear();
            for shape in &output.shapes {
                texts(&shape.shape, &mut drawn);
            }
            output.textures_delta.clear();
        }
        drawn
    }

    fn assert_upgrade_hint(drawn: &[(String, f32)], name: &str, detail: &str) {
        let title_y = drawn.iter().find(|(text, _)| text == name).unwrap().1;
        let detail_y = drawn.iter().find(|(text, _)| text == detail).unwrap().1;
        assert!(detail_y > title_y);
        assert!(!drawn.iter().any(|(text, _)| text.contains("Level")));
    }

    #[test]
    fn mine_chips_show_inventory_and_their_hints_name_the_technology_and_damage() {
        for count in 0..=3 {
            let mine = UnitUpgradeView {
                icon: unit((80, 80), None, 0x0d).icon,
                level: count,
                name: Some("Spider Mines".into()),
                effect: UpgradeEffect::Count {
                    damage: 125,
                    bonus: 0,
                    kind: Some(DamageKind::Explosive),
                },
            };
            let drawn = rendered_upgrade_texts(&mine);
            // Inventory stays on the chip even at zero; the tooltip names the technology and damage.
            let expected = count.to_string();
            assert_eq!(
                drawn.iter().filter(|(text, _)| text == &expected).count(),
                1
            );
            assert_upgrade_hint(&drawn, "Spider Mines", "Damage: 125");
        }
    }

    #[test]
    fn armor_and_shield_tooltips_show_legacy_base_and_bonus_values() {
        for (base, bonus, expected) in [(0, 0, "0"), (1, 0, "1"), (1, 3, "1+3"), (1, 5, "1+5")] {
            let armor = UnitUpgradeView {
                icon: unit((80, 80), None, 0x11d).icon,
                level: bonus as u8,
                name: Some("Protoss Ground Armor".into()),
                effect: UpgradeEffect::Armor {
                    base,
                    bonus,
                    size: Some(UnitSize::Small),
                },
            };
            assert_upgrade_hint(
                &rendered_upgrade_texts(&armor),
                "Protoss Ground Armor",
                &format!("Armor: {expected}"),
            );
        }
        for (level, expected) in [(0, "0"), (1, "0+1"), (2, "0+2"), (3, "0+3")] {
            let shields = UnitUpgradeView {
                icon: unit((80, 80), None, 0x12a).icon,
                level,
                name: Some("Protoss Plasma Shields".into()),
                effect: UpgradeEffect::Shields,
            };
            assert_upgrade_hint(
                &rendered_upgrade_texts(&shields),
                "Protoss Plasma Shields",
                &format!("Shields: {expected}"),
            );
        }
    }

    #[test]
    fn weapon_tooltips_show_damage_without_a_separate_level_line() {
        let weapon = UnitUpgradeView {
            icon: unit((80, 80), None, 0x11f).icon,
            level: 3,
            name: Some("Gauss Rifle".into()),
            effect: UpgradeEffect::Damage(vec![WeaponDamageView {
                name: Some("Gauss Rifle".into()),
                base: 6,
                bonus: 3,
                hits: 1,
                kind: Some(DamageKind::Normal),
            }]),
        };
        assert_upgrade_hint(
            &rendered_upgrade_texts(&weapon),
            "Gauss Rifle",
            "Damage: 6+3",
        );
    }

    fn damage(kinds: &[Option<DamageKind>]) -> UpgradeEffect {
        UpgradeEffect::Damage(
            kinds
                .iter()
                .map(|&kind| WeaponDamageView {
                    name: None,
                    base: 20,
                    bonus: 0,
                    hits: 1,
                    kind,
                })
                .collect(),
        )
    }

    #[test]
    fn a_kind_of_damage_shares_its_color_with_the_size_it_does_full_damage_to() {
        for (kind, size, color) in [
            (
                DamageKind::Concussive,
                UnitSize::Small,
                Some(theme::TYPE_CONCUSSIVE),
            ),
            (DamageKind::Normal, UnitSize::Medium, None),
            (
                DamageKind::Explosive,
                UnitSize::Large,
                Some(theme::TYPE_EXPLOSIVE),
            ),
        ] {
            assert_eq!(kind.color(), color);
            assert_eq!(size.color(), color);
        }
    }

    #[test]
    fn hints_name_the_kind_of_damage_and_the_size_of_the_unit() {
        let hint = |effect| {
            rendered_upgrade_texts(&UnitUpgradeView {
                icon: unit((80, 80), None, 0x11f).icon,
                level: 0,
                name: Some("Chip".into()),
                effect,
            })
        };
        assert_upgrade_hint(
            &hint(damage(&[Some(DamageKind::Concussive)])),
            "Chip",
            "Concussive damage",
        );
        assert_upgrade_hint(
            &hint(UpgradeEffect::Armor {
                base: 1,
                bonus: 0,
                size: Some(UnitSize::Large),
            }),
            "Chip",
            "Large unit",
        );
        let untyped = hint(damage(&[None]));
        assert!(!untyped.iter().any(|(text, _)| text.ends_with(" damage")));
    }

    #[test]
    fn multi_hit_weapon_tooltips_preserve_damage_per_hit_and_show_the_attack_count() {
        for (name, base, bonus, hits, expected) in [
            ("Psi Blades", 8, 3, 2, "8+3 \u{d7}2"),
            ("Flame Thrower", 8, 3, 2, "8+3 \u{d7}2"),
            ("Hellfire Missile Pack", 10, 6, 2, "10+6 \u{d7}2"),
            ("Anti-Matter Missiles", 14, 3, 2, "14+3 \u{d7}2"),
            ("Halo Rockets", 6, 0, 8, "6 \u{d7}8"),
            ("Halo Rockets", 6, 3, 8, "6+3 \u{d7}8"),
        ] {
            let weapon = UnitUpgradeView {
                icon: unit((80, 80), None, 0x11f).icon,
                level: 3,
                name: Some(name.into()),
                effect: UpgradeEffect::Damage(vec![WeaponDamageView {
                    name: Some(name.into()),
                    base,
                    bonus,
                    hits,
                    kind: Some(DamageKind::Normal),
                }]),
            };
            assert_upgrade_hint(
                &rendered_upgrade_texts(&weapon),
                name,
                &format!("Damage: {expected}"),
            );
        }
    }

    #[test]
    fn fighter_inventory_tooltips_show_upgraded_damage_and_keep_counts_out_of_the_tooltip() {
        for (name, damage, bonus, expected) in [
            ("Interceptors", 6, 3, "6+3"),
            ("Scarabs", 100, 25, "100+25"),
        ] {
            for count in [0, 3, 8] {
                let inventory = UnitUpgradeView {
                    icon: unit((80, 80), None, 0x49).icon,
                    level: count,
                    name: Some(name.into()),
                    effect: UpgradeEffect::Count {
                        damage,
                        bonus,
                        kind: Some(DamageKind::Normal),
                    },
                };
                let drawn = rendered_upgrade_texts(&inventory);
                assert_eq!(
                    drawn
                        .iter()
                        .filter(|(text, _)| text == &count.to_string())
                        .count(),
                    1
                );
                assert_upgrade_hint(&drawn, name, &format!("Damage: {expected}"));
            }
        }
    }

    #[test]
    fn the_hit_point_bar_reads_hit_points_alone() {
        // A dragoon with its shields stripped has a full bar of hit points, and a tile that is not.
        let stripped = unit((100, 100), Some((0, 100)), 0x42);
        assert_eq!(hit_point_fraction(&stripped), 1.0);
        assert_eq!(hit_point_fraction(&unit((0, 0), None, 0x42)), 1.0);
    }

    #[test]
    fn a_resource_reads_as_what_is_left_in_it_rather_than_its_health() {
        let mut minerals = unit((0, 0), None, 0xB0);
        minerals.hit_points = None;
        minerals.resources = Some(ResourcesLeftView {
            glyph: ResourceGlyph::Minerals,
            race: None,
            amount: 1500,
        });
        assert!(pools(&minerals).is_empty());
        assert_eq!(minerals.health_edge(), None);
        // Read out like a building whether or not the host calls it one.
        assert_eq!(selection(vec![minerals]).case(), SelectionCase::Building);

        // An assimilator on a geyser is worn down like any other building.
        let mut assimilator = unit((225, 450), Some((450, 450)), 0x9D);
        assimilator.building = true;
        assert_eq!(assimilator.health_edge(), Some(theme::TEXT_POSITIVE));
        assert_eq!(pools(&assimilator).len(), 2);
    }

    #[test]
    fn hit_points_are_written_in_the_color_of_hit_points_alone() {
        // A nexus with its shields down has lost none of its hit points, though its tile edge
        // reads it as half gone.
        let mut nexus = unit((750, 750), Some((0, 750)), 0x9A);
        nexus.building = true;
        assert_eq!(
            pools(&nexus),
            vec![((0, 750), BLUE80), ((750, 750), theme::TEXT_POSITIVE)]
        );
        assert_eq!(nexus.health_edge(), Some(theme::TEXT_WARNING));

        let hurt = unit((200, 750), Some((750, 750)), 0x9A);
        assert_eq!(pools(&hurt)[1], ((200, 750), theme::TEXT_NEGATIVE));
    }

    #[test]
    fn the_panel_gives_way_where_its_slot_has_no_room() {
        let slot = |ceiling: f32| StackSlot {
            bottom: 16.0,
            span: crate::observer::layout::Span {
                left: 0.0,
                right: 1280.0,
            },
            anchor: crate::observer::StackAnchor::Right,
            ceiling,
            screen_bottom: 960.0,
        };
        assert!(fits(slot(100.0)));
        assert!(!fits(slot(960.0 - 16.0 - PANEL_HEIGHT)));
    }

    const TILE: Rect = Rect::from_min_max(pos2(40.0, 40.0), pos2(80.0, 80.0));

    /// Clicks the middle of a unit's tile with `button` while `modifiers` are held, the way the
    /// host reports them: on every pointer event and restated for the whole frame.
    fn click_tile(button: PointerButton, modifiers: Modifiers) -> Option<SelectedUnitClick> {
        click_tile_held(button, modifiers, modifiers)
    }

    /// [`click_tile`] with the pointer events carrying `on_click` and the frames restating
    /// `for_frame`, as when a key comes up between the click and the frame that reads it.
    fn click_tile_held(
        button: PointerButton,
        on_click: Modifiers,
        for_frame: Modifiers,
    ) -> Option<SelectedUnitClick> {
        let ctx = Context::default();
        let pos = TILE.center();
        let press = |pressed| Event::PointerButton {
            pos,
            button,
            pressed,
            modifiers: on_click,
        };
        let events = [
            vec![Event::PointerMoved(pos)],
            vec![press(true)],
            vec![press(false)],
        ];
        let mut clicked = None;
        for (frame, mut events) in events.into_iter().enumerate() {
            events.insert(0, Event::ModifiersChanged(for_frame));
            let raw = RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0))),
                time: Some(frame as f64 * 0.1),
                events,
                ..Default::default()
            };
            ctx.run_ui(raw, |ui| {
                clicked = unit_target(ui, TILE, 3);
            })
            .textures_delta
            .clear();
        }
        clicked
    }

    #[test]
    fn a_click_on_a_unit_reads_the_modifiers_held() {
        let ctrl_shift = Modifiers {
            shift: true,
            ctrl: true,
            ..Modifiers::NONE
        };
        let primary = PointerButton::Primary;
        assert_eq!(
            click_tile(primary, Modifiers::NONE),
            Some(SelectedUnitClick::Pick(3))
        );
        assert_eq!(
            click_tile(primary, Modifiers::SHIFT),
            Some(SelectedUnitClick::Deselect(3))
        );
        assert_eq!(
            click_tile(primary, Modifiers::CTRL),
            Some(SelectedUnitClick::PickKind(3))
        );
        assert_eq!(
            click_tile(primary, ctrl_shift),
            Some(SelectedUnitClick::Deselect(3))
        );
        assert_eq!(
            click_tile(PointerButton::Secondary, Modifiers::CTRL),
            Some(SelectedUnitClick::Follow(3))
        );
    }

    #[test]
    fn a_click_reads_the_keys_held_on_the_click_rather_than_the_frames() {
        let primary = PointerButton::Primary;
        assert_eq!(
            click_tile_held(primary, Modifiers::SHIFT, Modifiers::NONE),
            Some(SelectedUnitClick::Deselect(3))
        );
        assert_eq!(
            click_tile_held(primary, Modifiers::NONE, Modifiers::CTRL),
            Some(SelectedUnitClick::Pick(3))
        );
    }
}
