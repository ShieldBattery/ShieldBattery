//! The overlay's type styles.
//!
//! A [`TextSpec`] is a font, a color and its tracking together, because the design's styles are all
//! three at once: a panel title is not Sofia 13 that happens to be uppercase, it is uppercase Sofia
//! 13 tracked by 1.8. Every style hands out a [`LayoutJob`] rather than a `RichText`, since
//! `RichText` cannot carry letter spacing and silently dropping the tracking would make two call
//! sites of the same style disagree.

use std::sync::Arc;

use egui::epaint::text::{ByteIndex, FontsView};
use egui::text::{LayoutJob, LayoutSection, TextFormat, TextWrapping};
use egui::{Align, Color32, Context, FontFamily, FontId, Galley, Rect, Ui};

use crate::fonts;
use crate::kit::theme;

/// The smallest size anything renders at. Below this the overlay is unreadable over gameplay, so
/// sizes are clamped rather than trusted.
pub const MIN_SIZE: f32 = 11.0;

/// The weights body copy is set in.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BodyWeight {
    Regular,
    Medium,
    Strong,
    Semibold,
}

impl BodyWeight {
    fn family(self) -> FontFamily {
        match self {
            BodyWeight::Regular => fonts::body(),
            BodyWeight::Medium => fonts::body_medium(),
            BodyWeight::Strong => fonts::body_strong(),
            BodyWeight::Semibold => fonts::body_semibold(),
        }
    }
}

/// One type style: the face and size, the color, the tracking, whether the style speaks in
/// capitals, and whether its digits are tabular.
#[derive(Clone)]
pub struct TextSpec {
    pub font: FontId,
    pub color: Color32,
    pub letter_spacing: f32,
    pub uppercase: bool,
    /// Whether every digit is set in a cell as wide as the widest one, so a number that ticks keeps
    /// its width and whatever is aligned against it holds still. The faces' own digits are
    /// proportional and egui has no way to ask a font for its tabular ones, so the cells are made
    /// at layout (see [`TextSpec::layout`]).
    pub tabular: bool,
}

impl TextSpec {
    fn new(size: f32, family: FontFamily, color: Color32) -> TextSpec {
        TextSpec {
            font: FontId::new(size.max(MIN_SIZE), family),
            color,
            letter_spacing: 0.0,
            uppercase: false,
            tabular: false,
        }
    }

    /// The same style with tabular digits, for a number that changes while it is on screen: a
    /// clock, a countdown, a count running up.
    pub fn tabular(mut self) -> TextSpec {
        self.tabular = true;
        self
    }

    /// The same style in another color, for the rows where a value carries its own meaning.
    pub fn with_color(mut self, color: Color32) -> TextSpec {
        self.color = color;
        self
    }

    /// The same style at another size, clamped to the readable minimum.
    pub fn with_size(mut self, size: f32) -> TextSpec {
        self.font.size = size.max(MIN_SIZE);
        self
    }

    /// The same style tracked differently, for a label set tighter or looser than its style's own.
    pub fn with_letter_spacing(mut self, letter_spacing: f32) -> TextSpec {
        self.letter_spacing = letter_spacing;
        self
    }

    pub fn format(&self) -> TextFormat {
        TextFormat {
            font_id: self.font.clone(),
            extra_letter_spacing: self.letter_spacing,
            color: self.color,
            valign: Align::Center,
            ..TextFormat::default()
        }
    }

    /// The text as a single-line job in this style, with the style's capitalization applied.
    pub fn job(&self, text: &str) -> LayoutJob {
        let mut job = LayoutJob::single_section(self.apply_case(text), self.format());
        job.wrap = TextWrapping::no_max_width();
        job
    }

    /// The text as a job that wraps at `wrap_width`.
    pub fn job_wrapped(&self, text: &str, wrap_width: f32) -> LayoutJob {
        let mut job = self.job(text);
        job.wrap.max_width = wrap_width;
        job
    }

    /// The text as a job that wraps at `wrap_width` with its lines centered on each other.
    ///
    /// The job's origin is then the middle of the block rather than its left edge, which is what a
    /// caller painting the galley has to place it by.
    pub fn job_centered(&self, text: &str, wrap_width: f32) -> LayoutJob {
        let mut job = self.job_wrapped(text, wrap_width);
        job.halign = Align::Center;
        job
    }

    /// The text as a single-line job that elides with an ellipsis rather than growing past
    /// `max_width`.
    ///
    /// What a translated or player-chosen string may not do is push a layout wider than the space
    /// it was given: a name column that grows with its longest name moves every column beside it.
    pub fn job_truncated(&self, text: &str, max_width: f32) -> LayoutJob {
        let mut job = self.job(text);
        job.wrap = TextWrapping {
            max_width,
            max_rows: 1,
            break_anywhere: true,
            overflow_character: Some('\u{2026}'),
        };
        job
    }

    /// Lays the text out now, for widgets that paint their own label and need its size first.
    ///
    /// A widget or a `ui.label` handed one of this style's jobs lays it out without the style, so
    /// a tabular style has to be laid out here, or through [`layout`](Self::layout).
    pub fn galley(&self, ui: &Ui, text: &str) -> Arc<Galley> {
        self.layout(ui.ctx(), self.job(text))
    }

    /// Lays out `job`, one of this style's jobs, with the style's tabular digits when it has them.
    /// Every widget that lays out a style's text goes through here, so a tabular style is tabular
    /// wherever it is drawn.
    pub fn layout(&self, ctx: &Context, job: LayoutJob) -> Arc<Galley> {
        ctx.fonts_mut(|fonts| {
            if !self.tabular {
                return fonts.layout_job(job);
            }
            let widest = widest_digit(fonts, &self.font);
            // The width the cells add up to: the text with every digit its widest. A section's
            // leading space is all a job can put around a glyph, so the half cell after the last
            // digit is owed here, and laying the extent out this way also keeps it clear of the
            // glyphs' snapping to whole pixels, which would leave it moving a hair as digits change.
            let mut widest_job = job.clone();
            widest_job.text = job
                .text
                .chars()
                .map(|c| if c.is_ascii_digit() { widest } else { c })
                .collect();
            let width = fonts.layout_job(widest_job).size().x;
            let tabular = tabular_job(fonts, job);
            let galley = fonts.layout_job(tabular);
            if (galley.size().x - width).abs() < f32::EPSILON {
                return galley;
            }
            let mut galley = (*galley).clone();
            galley.rect.max.x = galley.rect.min.x + width;
            Arc::new(galley)
        })
    }

    /// How tall one line of this style is.
    pub fn row_height(&self, ui: &Ui) -> f32 {
        let font = self.font.clone();
        ui.ctx().fonts_mut(|fonts| fonts.row_height(&font))
    }

    fn apply_case(&self, text: &str) -> String {
        if self.uppercase {
            caps(text)
        } else {
            text.to_string()
        }
    }
}

/// The widest of `font`'s digits, whose width is every digit's cell.
fn widest_digit(fonts: &mut FontsView<'_>, font: &FontId) -> char {
    ('0'..='9')
        .map(|digit| (digit, fonts.glyph_width(font, digit)))
        .fold(('0', 0.0), |widest, digit| match digit.1 > widest.1 {
            true => digit,
            false => widest,
        })
        .0
}

/// `job` with each digit made its own section, centered in a cell as wide as its face's widest digit
/// by the leading space of its section and of the one after it. The room owed after the last digit
/// is the caller's to add.
///
/// A section starts without the style's tracking (it only goes between characters within one), so
/// every section after the first leads with it too.
fn tabular_job(fonts: &mut FontsView<'_>, job: LayoutJob) -> LayoutJob {
    let mut sections = Vec::new();
    let mut owed = 0.0;
    for section in &job.sections {
        let font = &section.format.font_id;
        let widest = widest_digit(fonts, font);
        let cell = fonts.glyph_width(font, widest);
        let (start, end) = (section.byte_range.start.0, section.byte_range.end.0);
        // Each run of the section split out of it, with the space that leads it.
        let mut runs: Vec<(usize, usize, f32)> = Vec::new();
        let mut text_from: Option<usize> = None;
        for (offset, c) in job.text[start..end].char_indices() {
            let at = start + offset;
            if !c.is_ascii_digit() {
                text_from.get_or_insert(at);
                continue;
            }
            if let Some(from) = text_from.take() {
                runs.push((from, at, owed));
                owed = 0.0;
            }
            let pad = (cell - fonts.glyph_width(font, c)).max(0.0) / 2.0;
            runs.push((at, at + c.len_utf8(), owed + pad));
            owed = pad;
        }
        if let Some(from) = text_from {
            runs.push((from, end, owed));
            owed = 0.0;
        }
        for (index, (from, to, lead)) in runs.into_iter().enumerate() {
            // The section's own leading space goes before its first run only, and the tracking
            // before every run but the job's very first.
            let own = if index == 0 {
                section.leading_space
            } else {
                0.0
            };
            let tracking = match sections.is_empty() {
                true => 0.0,
                false => section.format.extra_letter_spacing,
            };
            sections.push(LayoutSection {
                leading_space: own + lead + tracking,
                byte_range: ByteIndex(from)..ByteIndex(to),
                format: section.format.clone(),
            });
        }
    }
    LayoutJob { sections, ..job }
}

/// The title of a modal dialog.
pub fn dialog_title() -> TextSpec {
    TextSpec::new(22.0, fonts::display(), theme::ACCENT)
}

/// A headline in the display face, for the few moments the screen is meant to stop on.
pub fn headline(size: f32) -> TextSpec {
    TextSpec::new(size, fonts::display(), theme::ACCENT)
}

/// The title of a panel, in capitals with the tracking that keeps them from clumping.
pub fn panel_title() -> TextSpec {
    TextSpec {
        letter_spacing: 1.8,
        uppercase: true,
        ..TextSpec::new(13.0, fonts::display(), theme::TIER0_HEADER)
    }
}

/// The title of a hero panel: the panel style in the tier's own amber.
pub fn hero_title() -> TextSpec {
    panel_title().with_color(theme::TIER1_HEADER)
}

/// Any number the player reads as a quantity: resources, timers, rates, percentages. Tabular,
/// since nearly every number the overlay shows either changes while it is on screen or stands in a
/// column with others.
pub fn numeral(size: f32) -> TextSpec {
    TextSpec::new(size, fonts::condensed(), theme::TEXT_PRIMARY).tabular()
}

/// A number that is the point of what it is in, set heavy enough to survive a glance at a stream.
/// Tabular, like [`numeral`].
pub fn numeral_strong(size: f32) -> TextSpec {
    TextSpec::new(size, fonts::condensed_semibold(), theme::TEXT_PRIMARY).tabular()
}

/// A player's name, which the design sets in the display face at a size that survives a glance.
pub fn player_name(size: f32) -> TextSpec {
    TextSpec::new(size, fonts::display(), theme::TEXT_PRIMARY)
}

/// Running text.
pub fn body(size: f32, weight: BodyWeight) -> TextSpec {
    TextSpec::new(size, weight.family(), theme::TEXT_PRIMARY)
}

/// How far down a laid-out galley its first line's baseline sits, which is what text of different
/// faces and sizes set side by side lines up on. The bottom of the galley for one with nothing in
/// it.
pub fn baseline(galley: &Galley) -> f32 {
    galley
        .rows
        .first()
        .and_then(|row| row.row.glyphs.first().map(|glyph| row.pos.y + glyph.pos.y))
        .unwrap_or(galley.size().y)
}

/// The extent of a laid-out line's letters relative to its origin, leaving out the room the face
/// keeps above and below them: what text is centered by where its own glyphs have to look centered,
/// rather than the box the face would leave them in.
pub fn ink_bounds(galley: &Galley) -> Rect {
    galley.rows.first().map_or(galley.rect, |row| {
        row.visuals.mesh_bounds.translate(row.pos.to_vec2())
    })
}

/// The heading over a column of values.
pub fn column_label() -> TextSpec {
    TextSpec {
        letter_spacing: 0.8,
        uppercase: true,
        ..TextSpec::new(11.0, fonts::body_medium(), theme::TEXT_DIM)
    }
}

/// A button's single-verb label.
pub fn button_label(size: f32) -> TextSpec {
    TextSpec {
        letter_spacing: 1.8,
        uppercase: true,
        ..TextSpec::new(size, fonts::display(), theme::TEXT_PRIMARY)
    }
}

/// How many control characters BW's text encoding reserves. A byte below this is a directive to
/// the renderer rather than a character to draw.
pub const BW_CONTROL_CODE_COUNT: usize = 0x20;

/// The text color each of BW's inline control characters selects, indexed by the control character's
/// own value. `None` marks a code that selects no color — an alignment or visibility directive, or
/// a value the renderer ignores — and such a code is dropped from the text rather than drawn.
///
/// The hues are BW's; the lightness is not. BW draws chat over the game's own console band, and
/// several of its codes (player 6's brown, player 9's green, player 2's blue) are dark enough that a
/// literal copy would be unreadable on the overlay's surfaces. Each is lifted to a value that reads
/// at body size while staying the color the sender picked.
pub fn bw_chat_colors() -> [Option<Color32>; BW_CONTROL_CODE_COUNT] {
    BW_CHAT_COLORS
}

const BW_CHAT_COLORS: [Option<Color32>; BW_CONTROL_CODE_COUNT] = {
    let mut colors = [None; BW_CONTROL_CODE_COUNT];
    colors[0x02] = Some(Color32::from_rgb(0x9A, 0xB2, 0xFF)); // pale blue
    colors[0x03] = Some(Color32::from_rgb(0xFC, 0xFC, 0x5C)); // yellow
    colors[0x04] = Some(Color32::from_rgb(0xED, 0xF7, 0xFE)); // white
    colors[0x05] = Some(Color32::from_rgb(0x91, 0x98, 0xA1)); // grey
    colors[0x06] = Some(Color32::from_rgb(0xFF, 0x5E, 0x5E)); // red
    colors[0x07] = Some(Color32::from_rgb(0x6A, 0xE3, 0x7E)); // green
    colors[0x08] = Some(Color32::from_rgb(0xF4, 0x4A, 0x4A)); // player 1, red
    colors[0x0E] = Some(Color32::from_rgb(0x58, 0x8C, 0xFF)); // player 2, blue
    colors[0x0F] = Some(Color32::from_rgb(0x3C, 0xD0, 0xAC)); // player 3, teal
    colors[0x10] = Some(Color32::from_rgb(0xB0, 0x74, 0xC8)); // player 4, purple
    colors[0x11] = Some(Color32::from_rgb(0xF8, 0x96, 0x28)); // player 5, orange
    colors[0x15] = Some(Color32::from_rgb(0xBA, 0x7A, 0x54)); // player 6, brown
    colors[0x16] = Some(Color32::from_rgb(0xCC, 0xE0, 0xD0)); // player 7, white
    colors[0x17] = Some(Color32::from_rgb(0xFC, 0xFC, 0x5C)); // player 8, yellow
    colors[0x18] = Some(Color32::from_rgb(0x4C, 0xC4, 0x4C)); // player 9, green
    colors[0x19] = Some(Color32::from_rgb(0xFC, 0xFC, 0x94)); // player 10, pale yellow
    colors[0x1B] = Some(Color32::from_rgb(0x8C, 0xEC, 0x98)); // pale green
    colors[0x1C] = Some(Color32::from_rgb(0x96, 0xA0, 0xC8)); // blue-grey
    colors[0x1D] = Some(Color32::from_rgb(0x3C, 0xDC, 0xF4)); // cyan
    colors[0x1E] = Some(Color32::from_rgb(0x48, 0xD4, 0xC4)); // turquoise
    colors[0x1F] = Some(Color32::from_rgb(0xA0, 0xE8, 0xE0)); // pale turquoise
    colors
};

/// The control character that returns the rest of a line to the color the line started in.
pub const BW_DEFAULT_COLOR_CODE: char = '\x01';

/// BW's player color codes: the inline codes that select one of the colors a player can be on the
/// map, in the order of those colors (red, blue, teal, purple, orange, brown, white, yellow, green,
/// pale yellow).
pub const BW_PLAYER_COLOR_CODES: [u8; 10] =
    [0x08, 0x0E, 0x0F, 0x10, 0x11, 0x15, 0x16, 0x17, 0x18, 0x19];

/// The player color code whose color is nearest `color`, for text that names a player in the color
/// they are on the map. BW's text has no code for an arbitrary color, so this is the closest of its
/// player colors; a game that draws the name in the player's exact color recognizes it by this
/// code. Distances are weighted the way the eye weighs them (the "redmean" approximation), so a
/// player's hue wins over a code that is merely as bright.
pub fn nearest_bw_chat_color_code(color: Color32) -> char {
    let distance = |code: Color32| {
        let mean_red = (i32::from(color.r()) + i32::from(code.r())) / 2;
        let [dr, dg, db] = [
            i32::from(color.r()) - i32::from(code.r()),
            i32::from(color.g()) - i32::from(code.g()),
            i32::from(color.b()) - i32::from(code.b()),
        ];
        (((512 + mean_red) * dr * dr) >> 8) + 4 * dg * dg + (((767 - mean_red) * db * db) >> 8)
    };
    let (code, _) = BW_PLAYER_COLOR_CODES
        .into_iter()
        .filter_map(|code| BW_CHAT_COLORS[usize::from(code)].map(|choice| (code, distance(choice))))
        .min_by_key(|&(_, distance)| distance)
        .unwrap_or((BW_DEFAULT_COLOR_CODE as u8, 0));
    char::from(code)
}

/// Lays `text` out in `spec`, reading BW's inline color codes the way the game does: a control
/// character colors everything after it, and the control characters themselves never draw. Wraps at
/// `wrap_width`.
///
/// A run before any code takes the spec's own color, so text that selects none reads as the style
/// meant it to. The spec's capitalization is deliberately not applied: this is text a player typed,
/// and shouting it back at them is not the overlay's to do.
pub fn bw_colored_job(spec: &TextSpec, text: &str, wrap_width: f32) -> LayoutJob {
    let mut job = LayoutJob::default();
    job.wrap.max_width = wrap_width;
    append_bw_colored(&mut job, spec, text, 0.0);
    job
}

/// A player that text can name in the color they are on the map.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct NamedPlayerColor {
    pub name: String,
    pub color: Color32,
}

/// Which of `names` the text after a player color code names as that player: the name, then
/// [`BW_DEFAULT_COLOR_CODE`]. That is how text names a player in their own color when the code
/// alone, the nearest BW has, would not be it. A name that is a prefix of another is told apart by
/// the code after it.
pub fn player_named_after_code<'a>(
    rest: &[u8],
    names: impl IntoIterator<Item = &'a [u8]>,
) -> Option<usize> {
    let end = BW_DEFAULT_COLOR_CODE as u8;
    names.into_iter().position(|name| {
        !name.is_empty() && rest.get(name.len()) == Some(&end) && rest.starts_with(name)
    })
}

/// Appends `text` to `job` the way [`bw_colored_job`] lays it out, for a line that carries
/// something in front of the player's words. `leading_space` is the gap before the first run,
/// and only the first: a color code changes nothing about where the words sit.
pub fn append_bw_colored(job: &mut LayoutJob, spec: &TextSpec, text: &str, leading_space: f32) {
    append_bw_colored_naming(job, spec, text, leading_space, &[]);
}

/// [`append_bw_colored`], drawing a name of `players` that the text gives in their own color (see
/// [`player_named_after_code`]) in that player's color rather than the code's.
pub fn append_bw_colored_naming(
    job: &mut LayoutJob,
    spec: &TextSpec,
    text: &str,
    leading_space: f32,
    players: &[NamedPlayerColor],
) {
    let colors = bw_chat_colors();
    let mut format = spec.format();
    let mut run = String::new();
    let mut leading_space = leading_space;
    for (pos, c) in text.char_indices() {
        let code = c as usize;
        if code >= BW_CONTROL_CODE_COUNT {
            run.push(c);
            continue;
        }
        let named = BW_PLAYER_COLOR_CODES
            .contains(&(code as u8))
            .then(|| {
                let rest = &text.as_bytes()[pos + 1..];
                player_named_after_code(rest, players.iter().map(|p| p.name.as_bytes()))
            })
            .flatten();
        let color = match (c == BW_DEFAULT_COLOR_CODE, named) {
            (true, _) => Some(spec.format().color),
            (false, Some(player)) => Some(players[player].color),
            (false, None) => colors[code],
        };
        if let Some(color) = color {
            if !run.is_empty() {
                job.append(&run, leading_space, format.clone());
                leading_space = 0.0;
                run.clear();
            }
            format.color = color;
        }
    }
    if !run.is_empty() {
        job.append(&run, leading_space, format);
    }
}

/// Uppercases `text` unless it contains CJK.
///
/// Hangul, Han and Kana have no case, and a string containing them was written the way it is meant
/// to be read: uppercasing the Latin fragments around them would leave a sentence shouting in one
/// half and speaking in the other. The tracking of a capitalized style still applies, which is what
/// keeps such a label the same shape as its siblings.
pub fn caps(text: &str) -> String {
    if text.chars().any(is_cjk) {
        text.to_string()
    } else {
        text.to_uppercase()
    }
}

/// Whether `c` belongs to a script that has no case distinction and must be left as written.
fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x1100..=0x11FF        // Hangul jamo
        | 0x3040..=0x30FF      // Hiragana and katakana
        | 0x3130..=0x318F      // Hangul compatibility jamo
        | 0x31F0..=0x31FF      // Katakana phonetic extensions
        | 0x3400..=0x4DBF      // Han, extension A
        | 0x4E00..=0x9FFF      // Han
        | 0xA960..=0xA97F      // Hangul jamo extended-A
        | 0xAC00..=0xD7A3      // Hangul syllables
        | 0xD7B0..=0xD7FF      // Hangul jamo extended-B
        | 0xF900..=0xFAFF      // Han compatibility ideographs
        | 0x20000..=0x3FFFF    // Han, supplementary planes
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn widths(spec: &TextSpec, texts: &[&str]) -> Vec<f32> {
        let ctx = Context::default();
        crate::install_fonts_and_style(&ctx, &crate::DynamicFonts::default());
        let mut widths = Vec::new();
        let mut output = ctx.run_ui(egui::RawInput::default(), |_| {
            widths = texts
                .iter()
                .map(|text| spec.layout(&ctx, spec.job(text)).size().x)
                .collect();
        });
        output.textures_delta.clear();
        widths
    }

    #[test]
    fn tabular_digits_keep_a_number_one_width() {
        for spec in [
            numeral(30.0),
            button_label(12.5).with_letter_spacing(1.4).tabular(),
        ] {
            let widths = widths(&spec, &["0:19", "0:11", "1:08", "4:44"]);
            for width in &widths {
                assert!((width - widths[0]).abs() < 0.01, "{widths:?}");
            }
        }
        // The faces' own digits are not, which is the whole reason for the cells.
        let proportional = widths(
            &TextSpec {
                tabular: false,
                ..numeral(30.0)
            },
            &["1:11", "4:44"],
        );
        assert!(proportional[1] - proportional[0] > 1.0, "{proportional:?}");
    }

    #[test]
    fn tabular_digits_keep_the_text_around_them() {
        let spec = button_label(12.5).with_letter_spacing(1.4);
        let [plain, tabular] =
            [spec.clone(), spec.tabular()].map(|spec| widths(&spec, &["Drop in 0:26", "Drop in"]));
        // Without digits, a tabular style lays out as the plain one does.
        assert!(
            (plain[1] - tabular[1]).abs() < 0.01,
            "{plain:?} {tabular:?}"
        );
        // With them, the cells only ever widen it.
        assert!(tabular[0] >= plain[0] - 0.01, "{plain:?} {tabular:?}");
    }

    #[test]
    fn caps_leaves_caseless_scripts_alone() {
        assert_eq!(caps("options"), "OPTIONS");
        assert_eq!(caps("Русский текст"), "РУССКИЙ ТЕКСТ");
        assert_eq!(caps("한국어 텍스트"), "한국어 텍스트");
        assert_eq!(caps("简体中文"), "简体中文");
        // A mixed string is left as written rather than half-shouted.
        assert_eq!(caps("save 설정"), "save 설정");
    }

    /// The text of every section of `job`, paired with the color it is drawn in.
    fn sections(job: &LayoutJob) -> Vec<(String, Color32)> {
        job.sections
            .iter()
            .map(|section| {
                (
                    job.text[section.byte_range.start.0..section.byte_range.end.0].to_string(),
                    section.format.color,
                )
            })
            .collect()
    }

    fn body_spec() -> TextSpec {
        body(13.0, BodyWeight::Regular)
    }

    #[test]
    fn text_without_codes_stays_one_run_in_the_specs_own_color() {
        let spec = body_spec();
        let job = bw_colored_job(&spec, "gl hf", f32::INFINITY);
        assert_eq!(sections(&job), vec![("gl hf".to_string(), spec.color)]);
    }

    #[test]
    fn a_player_named_in_their_own_color_takes_their_color_not_the_codes() {
        let spec = body_spec();
        let lime = Color32::from_rgb(0xD2, 0xF5, 0x3C);
        let players = [
            NamedPlayerColor {
                name: "Bo".to_string(),
                color: Color32::from_rgb(1, 2, 3),
            },
            NamedPlayerColor {
                name: "Bob".to_string(),
                color: lime,
            },
        ];
        let mut job = LayoutJob::default();
        append_bw_colored_naming(
            &mut job,
            &spec,
            "Attack - \x17Bob\x01's Nexus",
            0.0,
            &players,
        );
        assert_eq!(
            sections(&job),
            vec![
                ("Attack - ".to_string(), spec.color),
                ("Bob".to_string(), lime),
                ("'s Nexus".to_string(), spec.color),
            ]
        );
        // Without the end code it is just a colored word, and a name nobody has is too.
        let yellow = bw_chat_colors()[0x17].unwrap();
        for text in ["\x17Bob says hi", "\x17Alice\x01"] {
            let mut job = LayoutJob::default();
            append_bw_colored_naming(&mut job, &spec, text, 0.0, &players);
            assert_eq!(sections(&job)[0].1, yellow, "{text:?}");
        }
    }

    #[test]
    fn a_name_after_a_code_needs_the_end_code_right_after_it() {
        let names: [&[u8]; 3] = [b"", b"claude-1", b"claude-10"];
        assert_eq!(player_named_after_code(b"claude-10\x01's", names), Some(2));
        assert_eq!(player_named_after_code(b"claude-1\x01's", names), Some(1));
        assert_eq!(player_named_after_code(b"claude-1", names), None);
        assert_eq!(player_named_after_code(b"\x01", names), None);
    }

    #[test]
    fn the_default_code_returns_to_the_lines_own_color() {
        let spec = body_spec();
        let job = bw_colored_job(&spec, "\x08Bob\x01's Nexus", f32::INFINITY);
        let red = bw_chat_colors()[0x08].unwrap();
        assert_eq!(
            sections(&job),
            vec![
                ("Bob".to_string(), red),
                ("'s Nexus".to_string(), spec.color),
            ]
        );
    }

    #[test]
    fn a_player_color_is_named_by_the_nearest_code() {
        for code in [0x08, 0x0E, 0x0F, 0x10, 0x11, 0x17] {
            let color = bw_chat_colors()[code].unwrap();
            assert_eq!(nearest_bw_chat_color_code(color), char::from(code as u8));
        }
        // SC:R's own player colors, which the codes approximate.
        assert_eq!(
            nearest_bw_chat_color_code(Color32::from_rgb(0xF4, 0x04, 0x04)),
            '\x08'
        );
        assert_eq!(
            nearest_bw_chat_color_code(Color32::from_rgb(0x0C, 0x48, 0xCC)),
            '\x0E'
        );
        // A color nearest a code that is no player's color still gets a player's code.
        for code in [0x02, 0x03, 0x04, 0x06, 0x07] {
            let color = bw_chat_colors()[code].unwrap();
            let chosen = nearest_bw_chat_color_code(color) as u8;
            assert!(
                BW_PLAYER_COLOR_CODES.contains(&chosen),
                "{code:#x} got {chosen:#x}"
            );
        }
    }

    #[test]
    fn a_color_code_colors_everything_after_it_and_never_draws() {
        let spec = body_spec();
        let job = bw_colored_job(&spec, "gg \x06wp \x07nice", f32::INFINITY);
        let red = bw_chat_colors()[0x06].unwrap();
        let green = bw_chat_colors()[0x07].unwrap();
        assert_eq!(
            sections(&job),
            vec![
                ("gg ".to_string(), spec.color),
                ("wp ".to_string(), red),
                ("nice".to_string(), green),
            ]
        );
        assert!(!job.text.contains('\x06'));
    }

    #[test]
    fn codes_that_select_no_color_are_dropped_without_splitting_the_run() {
        let spec = body_spec();
        // 0x0b/0x0c are BW's invisible codes and 0x12/0x13 its alignment marks: none of them is a
        // color, and none of them is text.
        let job = bw_colored_job(&spec, "\x13cen\x0btred\x12", f32::INFINITY);
        assert_eq!(sections(&job), vec![("centred".to_string(), spec.color)]);
    }

    #[test]
    fn a_line_of_nothing_but_codes_lays_out_empty() {
        let job = bw_colored_job(&body_spec(), "\x06\x07\x04", f32::INFINITY);
        assert!(job.sections.is_empty());
        assert!(job.text.is_empty());
    }

    #[test]
    fn sizes_never_fall_below_the_readable_minimum() {
        assert_eq!(numeral(8.0).font.size, MIN_SIZE);
        assert_eq!(
            body(9.0, BodyWeight::Regular).with_size(4.0).font.size,
            MIN_SIZE
        );
    }
}
