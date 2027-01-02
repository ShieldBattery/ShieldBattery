# overlay-ui

The presentation layer for ShieldBattery's in-game overlays, plus a native host to preview it
without launching StarCraft.

The **library** is what the injected game DLL links against: view-model types and pure egui render
functions over plain data (`disconnect`, `net_quality`, `game_menu`, `netstat`, `chat_history`,
`playback_controls`, `observer`), the color ramps (`colors`), the font families (`fonts`),
`install_fonts_and_style`, which installs the overlay's faces and base style on an `egui::Context`,
the UI kit (`kit`) every screen is drawn from, the translations (`i18n`) every string goes through,
and the `shell` that decides which of those screens is up and what the frame does with the player's
input. It has no BW, samase or Windows dependency, which is what makes it host-compilable. Nothing
here may depend on the preview host, and the host's own dependencies (eframe, image) are optional
and gated behind the `preview` feature, so the DLL never pulls them in.

## Fonts

Four faces are embedded in the binary, and three of them are variable fonts registered once per
weight the design uses (`FontTweak::coords` pins the `wght` axis, and `FontData` holds a `Cow`, so
the extra registrations borrow the same bytes):

| Family                                | Faces                                                                      |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `Proportional`                        | Inter 400                                                                  |
| `inter-500`, `inter-550`, `inter-600` | Inter at that weight                                                       |
| `display`                             | Sofia Sans 600 — titles, player names, button labels                       |
| `condensed`                           | Sofia Sans Condensed 400 — every numeral, then Inter 400 for anything else |
| `condensed-semibold`                  | Sofia Sans Condensed 600 — numerals read at a glance, then Inter 600       |

Every family then falls back to the Korean faces, the dynamic Simplified Chinese face, and finally
egui's own faces, so a string of mixed scripts resolves rather than showing boxes. Korean takes Do
Hyeon (embedded, a display face that sits beside Sofia Sans) first in `display`, and the dynamic Noto
Sans KR first everywhere else, since Do Hyeon's dense strokes smudge at body and label sizes. Each
chain ends in the other face, so Korean still renders when the dynamic face is missing. Ask
for a family through `fonts::body()`, `body_medium()`, `body_strong()`, `body_semibold()`,
`display()`, `condensed()` and `condensed_semibold()` rather than naming one, and prefer a
`kit::text` style over building a `FontId` by hand.

**Dynamic fonts.** The full Korean syllabary and the GB 2312 hanzi are megabytes each, so they are
not embedded: `load_dynamic_fonts(dir)` reads `NotoSansKR-Hangul.ttf` and `NotoSansSC-GB2312.ttf`
out of a directory and hands them to `install_fonts_and_style`. A missing file is not an error, it
is simply a face that is not registered. Both hosts follow the same rule for where that directory
is: **the `fonts` directory beside the binary**. The game DLL resolves its own module path and looks
in `<dll directory>/fonts`, which `game/build.bat` populates from `game/files/fonts/dynamic`; the
preview reads `game/files/fonts/dynamic` straight out of the checkout.

## Translations

Every string a screen shows goes through a macro, never a literal:

```rust
tr!("disconnect.waitingTitle", "Waiting for players")
tr!("disconnect.dropCountdown", "Drop in {{time}}", time = mmss(remaining))
tr_plural!("netstat.bufferTurns", turns, one = "{{count}} turn", other = "{{count}} turns")
```

The key and the default text must be literals, and further `name = expr` arguments fill the
`{{name}}` placeholders (`{{count}}` is always available to `tr_plural!`). That is the exact shape
`tools/i18next-rust-plugin.mjs` parses: `pnpm gen-translations` scans `game/**/*.rs` for these calls
and writes the defaults into `server/public/locales/en/game.json`, the `game` namespace beside the
app's own `global` one. The other four languages are filled in by `pnpm run i18n --ns game` and land
beside it. Keys are relative to the namespace, so they carry no `game.` prefix, and the nesting in
the JSON is the key's dotted path.

`build.rs` embeds whichever of the five catalogs exist at build time; a language nobody has
translated yet is simply not embedded. A lookup tries the active language, then English, then the
default written at the call site, so a missing key always renders a sentence. Plural forms are the
`_one` / `_few` / `_many` / `_other` sibling keys i18next writes, picked by the CLDR cardinal rules
for our five languages (hand-written in `i18n.rs`, tested there).

`i18n::set_locale` picks the language. The game DLL calls it from its settings handler with the tag
the app sends; the preview has a _Language_ knob. The preview also has a **pseudolocale** toggle,
which draws every string accented, bracketed and padded to roughly 135% of its English length: a
layout that survives it survives the translations, and anything not yet wrapped in `tr!` stays
conspicuously plain. Offline renders include one pseudolocale pass per translated screen.

## The kit

| Module         | What lives there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kit::theme`   | Every token: colors per tier, text colors, player colors, spacing, radii, hit targets, motion durations, interaction overlays. One unit of the design is one egui point, so these are plain point values — never scale them again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `kit::text`    | The type styles (`dialog_title`, `panel_title`, `numeral`, `numeral_strong`, `player_name`, `body`, `column_label`, `value_label`, `button_label`) as `TextSpec`s that hand out a `TextFormat`, a `LayoutJob` or a laid-out galley. A galley carries its color: `paint` draws it in the colors it was laid out in, and `paint_tinted` draws every letter in one color, for a color settled only after the text is measured. `caps` uppercases only what has a case, so Korean and Chinese labels stay as written. Nothing renders below 11 points. `bw_chat_colors` is BW's inline color-code table and `bw_colored_job` lays text out through it.                                                                                                                                                                                                               |
| `kit::tiers`   | The three surfaces: `tier0_panel` (ambient), `tier1_panel` (gradient, bevel, parameterised corners), `tier2_dialog` (scrim, double stroke, glow, inset shadow), plus the `gradient_round_rect` and chrome shapes they are built from. A dialog is a stack of bands rather than one padded box — `dialog_header` (ruled off below it), `dialog_body` and `dialog_footer` — so every dialog wears the same padding, and `dialog_content_width` / `dialog_outer_width` convert between the chrome and the room inside it. `dialog_title` paints the glowing title wherever the caller's layout puts it.                                                                                                                                                                                                                                                             |
| `kit::motion`  | `enter_exit` / `presence_area` (150 ms fade and slide, `None` once a surface is gone; `presence_area_from_top` for a surface hung from the top edge) and the pulse phase.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `kit::widgets` | Buttons (`Tier1`, `Tier2`, `Tier2Primary`, `Ghost`), `plate_button` with its `ButtonPlate` (the double-rect button a modal's stack of choices is built from: primary, standard, quiet, destructive, destructive-lit, locked), `chip_button`, `hold_to_confirm`, `segmented`, `tab_strip` (with `tab_strip_width` for a caller reserving room for one), `switch`, `slider`, `scrub_track`, `kbd`, `panel_header`, `stat_row`, `tag` / `tag_sized` / `tag_exact`, `status_dot`, `pulsing_dots`, `centered_paragraph`, `line_plot`, `sparkline`, `progress_bar`, `share_bar`, `paint_resource_glyph` (the mineral / gas / supply glyphs, drawn from paths so they render in a host that cannot reach BW's icon atlases), and `set_disabled`. Each takes a `&mut Ui`, allocates its own space and paints itself from the theme. The `_exact` and `_sized` variants are for cells in a fixed layout, which must not resize with what they hold. |

## The shell

`shell::Shell` is the state machine above the screens, and both hosts drive it once per frame:
`shell.frame(ctx, &HostFrame, &mut Views) -> FrameOutput`. `HostFrame` is what the host knows about
the game (the `Mode` the client is watching from, whether the game has started, whether BW's chat box
is open, whether one of BW's own dialogs is on top, how far into the game the simulation has got); `Views` holds the view-models the host built
this frame; `FrameOutput` carries the intents the shell wants carried out, the screen rects it owns
and the input capture it has taken. A rect is a `HitRect` rather than a bare one, because a surface
that scrolls has to ask for the mouse wheel as well as the pointer: the wheel is the game's by
default (SC:R zooms the map with it), so a host that does not hand it over leaves a long list
movable only by dragging its scrollbar.

Every policy lives here rather than in a host, so the game DLL and the preview can't drift and the
rules are testable without a game or a window.

A `Views` field is only filled on the frames its screen is up. The chat log in particular is a copy
of every line said this game, so both hosts build it only while `ModalId::ChatHistory` is on the
stack, and the DLL reuses the last one until its store's generation counter or the player colors
move.

A frame has three layers, drawn so each covers the one before it. **Ambient** (tier 0/1) panels sit
over live gameplay; the observer panel set belongs to `Observing`/`Replay`, while the `/netstat`
diagnostic panel is deliberately available in every mode, since only an explicit chat command puts it
on screen. **Hero** carries the match's identity, and the replay playback controls are drawn in it — at the
ambient tier's own chrome, since the plate sits in the corner of a live game rather than over it.
**Modal** (tier 2) is a stack, of which only the top is drawn.

**The observer panels** (`observer`) are what a watcher is told about a game they are not playing,
and a host builds all of them into one `ObserverView` for every frame it is observing or watching a
replay — again whether or not any of them is on screen. The **matchup bar** is the tier-1 surface
hanging off the top edge: two mirrored halves about a middle block holding the clock and a
`REPLAY`/`LIVE` tag, each half carrying a player's race chip (with a question mark badge on the race a random
pick resolved to), name, bank, supply and APM. A click on
a half is `Intent::ToggleVision`, which is how a watcher takes a player's vision; a player whose
vision is off is dimmed rather than dropped.

The bar has three forms, and `MatchupView::form()` picks the one a game's own shape calls for from
the `team` every player carries — which the game DLL takes from BW's own team numbers where the
game type has them, and otherwise derives from who has mutually allied whom, since a melee map
leaves every one of those numbers at zero however the players lined up. One player a side is the design's duel. Two a side stacks them,
one over the other, in a bar that is wider and half again as tall; the row is the same row in both
forms, and the wider bar's slack is spread across its cells rather than dropped into the name. Any
other shape gives the halves up entirely: the bar keeps its middle block alone and the game is read
from the **team cards** instead, a tier-1 card in each top corner carrying its side's supply, a row
per player with bank, supply and APM, and the side's own income, army, workers and unit trade along
the bottom — which is the number a team game is actually about, and one four columns of per-player
values answer only after the watcher has added them up themselves. Two cards at most, because the
design gives them the screen's two top corners and nothing else, so a free-for-all of three or more
sides keeps the clock alone.

The matchup can instead take the form of the **compact scoreboard** (`observer::scoreboard`), which
is the one a first-time watcher gets: a stats wing at the top of the right edge, as wide as the wings
stacked under it, with a row per player (color square, race icon, name, then minerals, gas, workers,
supply and APM) under a single row of headings drawn as glyphs, so each player is named once
and each column is labeled once for the whole game. It takes every shape of game, ruling its sides
apart the way the wings do, so it has no team cards, and keeps the clock in the middle of its title
row. `PanelPrefs::compact_scoreboard` says which form the matchup takes, and
`PanelPrefs::matchup_style()` reads it together with `matchup` as a `MatchupStyle` of `Bar`,
`Compact` or `Off`. The dock's matchup row offers all three as chips, `E` shows and hides the matchup
in whichever form it is in, and `Shift+E` switches forms. Both forms are drawn every frame with only
the chosen one shown, so a switch fades one out as the other comes in, and the wings under it ease to
their new place.

Nothing here is placed at the absolute height the design card draws it at. The cards are as tall as
the side they carry and every stats wing is as tall as the players it has rows for, so the shell
stacks them: each surface is placed under the bottom edge the one above it actually came out at.
That is what keeps a 4v4's economy table from being drawn through its timeline, and the same rule
puts production above whatever height the control groups reached.

Where the screen has no room for every panel the watcher wants, the ones that would stand in each
other's way take the room in the order they were turned on, the last first: turn production on in a
4v4 on a 1600-wide screen and it is drawn while the economy table it leaves no room for stays on,
its row in the dock saying so, until production goes again. The matchup, the minimap, the selection
panel and the playback controls are placed before any of them and never give way. Which panels are
in each other's way is worked out from where they would stand on this screen, the bottom panels'
column included wherever this screen puts it, before any of them is drawn.

A panel the watcher hides leaves its place to its neighbours rather than holding it empty, since the
screen it was taking is what hiding it asked for: close military and the graphs are drawn where
military was, close economy and the timeline moves up to the bar, and of the bottom panels each sits
on whatever is below it and slides down when a panel under it goes. They stand on the screen's
bottom edge, since an observer's screen keeps the minimap and nothing else of BW's console band, and
keep to a band of it running from the minimap's frame to the minimap's mirror image, short of the
replay plate's corner whether or not the plate is up: the bottom-right corner stays free for the
plate or a streamer's camera, and the selection panel never moves as the plate comes and goes. The
selection panel keeps the band's far end, and the column of production stood on control groups
keeps to the minimap: next to it on the bottom edge where the band has room for the two side by
side, and on the minimap's frame, lined up with the economy wing over it, where it does not. The two
lay their rows out on one grid of tiles, so production's stand straight over the control groups'.
Without that room control groups fold into two rows of five, which stand on the bottom edge between
the minimap and the selection panel where they fit there (every 4:3 screen), and under production
on the minimap's frame where they do not (a 720p replay). Nothing stands on the selection panel, and the plate keeps its corner on every screen. Every one of those offsets is animated rather than assigned, so
a panel crosses its neighbour's height instead of being redrawn somewhere else, and one that is
still fading out still holds its place while it does.

Under it hang four **stats wings**, tier-0 panels placed against the screen's own edges rather than
at absolute coordinates, so other aspect ratios keep them out of the middle. **Economy** (left) and
**military** (right) are tables of fixed-width columns, one row per player: worker count with how many
are idle, income per minute in each resource, and how that income has moved over the last minute; army
value in each resource, and the unit and worker kill-and-loss pairs. **Graphs** (right, under
military) plots one measurement of the whole game through the kit's `line_plot`, with a strip of
tabs under its header naming the five it could plot: `Shift+G` steps along that strip and `Ctrl+G`
back, wrapping at both ends, and a tab can be clicked instead. In a game with sides worth telling apart from the players on
them, two more chips at the right end of the same row switch between the sides and the players; it
plots the sides by default, since the question a team game poses is which side is ahead. Both tables split their rows the same
way, with a rule naming each side under the first, and a game with one player a side gets no rules
at all — a divider between every pair of rows would be a divider for nothing. **Timeline** (left, under economy) is a fixed six rows of `m:ss` plus
what happened, newest at the top, naming the thing it is about with the game's own icon rather than
with a word — the game hands out no readable names for two hundred units, upgrades and technologies.
The wings on the right keep the screen's edge and stop short of the dock under them, so a
control never covers a number; the table the dock expands into is allowed to sit over them, because
that is a surface the watcher has just opened. The **map-control bar** is the strip under the matchup bar, and is the one surface drawn
from a measurement the game does not keep: a host with none reports `None`, and then the bar is not
drawn, its dock row is not offered and its key is not consumed. It is also not drawn where the wings
leave no room for it, which is every screen narrower than the design's.

The **production panel** is the tier-0 strip of the bottom panels' column: a row per
player of the things they are making, with a count and a progress bar per tile, and a click on a tile is
`Intent::SelectProduction`, which the host turns into a selection of whatever is making it (asking
again walks to the next one). A tile is the one place these panels draw one of the game's own icons,
so the view carries both the texture id the host mapped and the atlas frame it is;
a host with no atlas draws the number instead — the timeline's and the control groups' icons follow
the same rule. The **control groups panel** is the strip under production: a row per player of the
ten number keys, in the order a keyboard reads them, each slot carrying its digit, the icon of
whatever the group is mostly made of and how many units are in it, folded into two rows of five
on a screen without room for the row. All ten are drawn whether or not
there is anything on them, because a row that only showed the groups a player happens to have would
move its slots every time one was made or lost; an empty slot and a key nobody has used in a
minute are both drawn dim, which is what the panel is read for. The **selection panel** stands at the
far end of the bottom edge, and is the game console's own selection with nothing else of the console
around it. It draws whichever reading the selection is: several units are the console's own twelve
slots in two rows of six, each with a bar for its shields, health and energy, as many as it has, and
nothing besides, since twelve sets of numbers at once are numbers nobody reads; one unit is drawn
large with whose it is and the numbers the console only ever shows for a selection of one — a bar
each for its health, shields and energy with what it has left written beside it, then the
upgrades it fights with (armor, shields, weapons, each a chip with its owner's level in the corner
and a card under the pointer putting the armor or damage it comes to into numbers
and naming the kind of damage or the unit's size, in purple for concussive damage and the small
units it does full damage to and in orange for explosive damage and large units), then what its
owner has researched for it (its spells, and the upgrades to its speed, range, sight, energy or
capacity, each a chip of its own past a wider gap, named by a card under the pointer), with what it
has killed at the end of its name's line; one building, or a transport or bunker with units inside,
is drawn smaller with those numbers under it, and with the units it is carrying beside them, each as
big as the room it takes up in there, and the upgrades it fights with beside those; anything making
something, a
building training or researching and an egg mid-morph alike, puts what is on the way, how far along
it is and what is queued behind it where those carried units would be, except a building that is
itself going up, which is named once and gets only its progress; and a selection of none leaves the
panel on screen saying so. No host
can draw a wireframe yet, so a tile carries the same icon or code the other panels fall back to, and
the tint the game puts on a wireframe goes on the tile's outline instead: green, yellow and red as
the unit's health and shields together fall through two thirds and a third. The body is the same
height in every one of those readings, since a watcher clicking around a map would otherwise move
every panel above it with every click. The
**obs dock** is part of whichever bottom panel holds the bottom-right corner. In a replay with the
playback controls up it is the top of their panel: a strip of keycaps over the plate, divided from it
by the plate's own edge, carrying the all-panels key and the panels a watcher turns on and off as
the game goes. Otherwise, while anything is selected, it is a column of keycaps two wide against
the selection panel's right edge and as tall as it, carrying every key but the selection panel's own,
the two drawn as one panel.
With neither the plate nor the selection panel on screen it is the strip again as a panel of its
own, standing on the bottom edge with its right edge where the column's would be, and in a replay
wider by a last key for the playback controls, the way back to the plate. The keycaps are lit
for the surfaces that are on, and the plate's panel with the strip on it is as tall as the selection
panel beside it. Expanded, the dock is a table with a row for each panel, its name and its key, and
the matchup's style chips in the matchup's row, listed in the order the keycaps come in: on the
strip opens upward into it, and beside the selection panel it opens over the pair of them. The
dock's all-panels button and the `A` key both hide and restore every panel except the dock, including
the playback controls. They share the same remembered panel set and leave the dock's visibility
unchanged. The dock becomes a floating strip when the playback controls and selection panel are
hidden, regardless of the pointer's position. A test holds the dock's rows to `Panel::ALL`, so a
panel built later cannot be left without a key on it.

The DLL fills the wings from `game_stats.rs`, a sampler that runs inside BW's own simulation step
once per second of game time and keeps two hours of per-player history, a timeline of what changed
between two samples, and what each player has on their number keys — read out of the game's own
table of unique unit ids, so a group's count is what recalling it would actually select, and marked
stale a minute after its key was last used. A key's uses (binding the selection to it, recalling it,
adding to it) come from each player's commands as the game runs them, kept by frame like the rest of
the history. It lives there rather than in the draw path because a replay seeking backwards re-runs
every frame at full speed with nothing drawn: a sampler that only saw drawn frames would come back to
a game it had missed most of. The preview has no game, so its wings come from the fake game's own
measurements evaluated backwards over the clock, which keeps an offline render of the same second
the same image every time.

**The playback controls** (`playback_controls`) are the one screen that acts on the game rather
than reporting on it. A host builds its view-model for every frame of a replay, whether or not the
plate is on screen, so the playback keys keep working with it hidden; the shell decides what is drawn and turns
both the plate's controls and those keys into `Intent::Seek` and `Intent::SetSpeed`, which a host
sends as the game's own replay commands. Two rules live in the shell rather than in either host: at
most one seek is in flight (a second sent while the first is pending is refused outright by the
game), and a dragged playhead is coalesced to its latest target a few times a second, since every
backward seek restarts the simulation from frame zero. `FrameOutput::transport_shown` is how a host
knows to hide SC:R's own plate, which does the same job in the same corner; it stays true through the
plate's exit, so the two never overlap.

**Input capture.** With no modal up, the pointer is decided by hit rects alone — a click that misses
every rect the frame reported is the game's — and the keyboard by whether an egui widget has focus or
a hotkey is bound. A capturing modal takes both outright: unit selection, drag-select and
move/attack commands all ride the same messages, so taking them all is what makes a modal behave like
a pause. A capturing modal also keeps the chat box shut, as the SC:R dialogs the modals stand in for
do: SC:R opens its chat box from the Enter _character_ rather than from a virtual key, so the capture
swallows typed characters along with `Key::Enter`. Letting them through would open a box behind the
modal whose letters the modal's own keys then answer to. The one modal the player can still chat from
is the wait for players (`ModalId::allows_chat`), where the people kept waiting are the ones with
something to say to each other; there a box that is open keeps the keyboard, every key belonging to
it (backspace, the arrows, Escape to close it). Under any other modal a box already open when it came
up is frozen, as SC:R's own dialogs freeze it: the modal takes every key, and a half-typed message
waits in the box until the modal is gone.

**The disconnect surface** (`disconnect`) has two forms of one view-model. While this client's own
link is fine it is the game's whole roster, one boxed row per other player: a dot and the player's
own color, their name, whether they are a teammate, what their connection is doing, and — for a
player the simulation is waiting on — the manual drop, outlined and inert until the relay would
honor it and lit red after. Everyone is listed, not only the players in trouble, because a list of
two names says nothing about how much of the game is still there. When our own link is the one that
is down there is nothing to report about anyone else, and the dialog becomes a single notice: how
long the attempt has been running, and the hold that gives up on it (`Intent::AbandonGame`, which no
host carries out yet).

**The in-game menu** (`game_menu`) stands in for SC:R's own: the wordmark and the game's clock over
the stack of things that can be done from here. Only _return to game_ reports itself today; the rest
are drawn because a menu missing half its entries is not the menu it replaces.

A modal the game's own state raises (the disconnect surface) is not dismissible — it is up exactly
while its condition holds — and takes input only once the connection problem is real: a passing stall
must never lock a player out of their own game. `Esc` and a click on the scrim close a dismissible
modal.

**Hotkeys** (`shell::hotkeys`) are one action-to-chord table, so making them user-customizable later
is settings plumbing rather than a shell change. They are consumed only while observing or watching a
replay, never while a modal of ours, one of BW's dialogs or the chat box owns the keyboard, and never
with Ctrl or Alt held (SC:R binds nearly every modified chord in game: `Alt+M` is its menu, `Ctrl+M`
its music). Shift is allowed through, since it scales an action rather than selecting a different
one. **A binding the shell cannot act on yet is not consumed**, so a key whose surface has not been
built leaves the game's own behavior alone.

| Action                               | Key       | Action                    | Key     |
| ------------------------------------ | --------- | ------------------------- | ------- |
| Pause / resume                       | `P`       | Playback controls         | `Y`     |
| Speed up / down                      | `U` / `D` | Military                  | `M`     |
| Seek back / forward (Shift: further) | `,` / `.` | Graphs (Shift/Ctrl: step) | `G`     |
| All panels                           | `A`       | Timeline                  | `T`     |
| Economy                              | `I`       | Control groups            | `H`     |
| Production                           | `F`       | Map control               | `N`     |
| Matchup (Shift: form)                | `E`       | Cycle vision              | `V`     |
| Minimap                              | `Q`       | Spoiler-free              | `L`     |
| Dock (Shift: form)                   | `R`       | Selection                 | `W`     |
| Player view (Shift: back)            | `C`       |                           |         |

**Holding `Alt`** (pressed without Ctrl, which with it is AltGr on many keyboards) brings up the
**on-screen count** (`observer::on_screen`) for as long as it is held, drawn on the map itself
rather than in a panel. Every unit in the main view gets the health bar SC:R draws under a selected
unit. The overlay only says which units get one (`FrameOutput::health_bars`); the host has the game
draw them, each in with its unit's sprite as a selected unit's is, so a bar is covered by whatever
stands in front of its unit. Buildings get none, and a unit in the watcher's selection keeps the
game's own. Pointing at a group's label with Alt held edges the label in light and hands the ids
of the units it counts to the host (`FrameOutput::highlighted_units`) to brighten the units
themselves where its renderer can (not under real-time lighting, whose sprite shaders ignore the
color the brightening is done with); nothing else of the game view changes. With nothing picked, each player's units are split into the
groups they stand in, every group getting a label
hung just above it: the player's name on a thin band of their own color, over a tile per kind of
unit in the group (its icon, or its code without an atlas, and how many), highest rank first
(units.dat's rank, the one that decides whose portrait and voice a mixed selection gets), six to a
line. What a dropship, shuttle or overlord carries is counted with it (`OnScreenUnitView::cargo`).
A group is every unit a chain of near pairs joins (`observer::on_screen::grouping`): two units
are near within three tiles on the map, or about seven where both are on the same orders (sent to the
same place or at the same target, as units strung out on their way somewhere are) or both at rest
(stopped, holding their positions, burrowed or sieged, which all count as one order), and always
near within 96 points on the screen, so groups merge as the view zooms out. A base's own workers,
gathering there or standing idle there, are one
group however far apart, never joined with anything else and labelled over the base's town hall,
where the label stays put as they go back and forth (a worker inside a refinery is still counted): an army standing in a mineral line is counted apart
from the workers mining it. A gathering worker belongs to the base whose town hall stands nearest
what it mines, and only once it is within reach of that town hall: workers sent to another base
group with each other on the way, not with any town hall they pass, and a hatchery beside a
mineral line takes no workers from the base they mine for. Workers putting up buildings, or on their way to, make groups of their
own as well; a worker pulled to fight groups as any other unit does. Whether two units are joined
depends only on where those two stand, so panning the view never regroups anything. Two units that
were together the frame before stay together out to a quarter past their reach, and units have to
have stood apart from their group, or with another, for a second before they are counted that way,
so units that drift apart and close up again as they move are never split and joined (a worker gone
to work at a base is counted with its workers at once). The label of a group that joins another
goes into that one's label, fading. A group's label keeps its place on the map while its
units mill about under it, and is moved only once the group has got out from under it, no further
than puts it back over the group, so a group on the march draws its label along at its own pace; a
label that has to move is quick about it and then still, and while it moves it is drawn where it is
rather than on whole pixels. A label hangs clear of the top of what is drawn of its units and needs
no room of its own, since it goes where its units are; one that would cover another moves up out of
the way, one under a panel steps just past the panel's nearest edge where there is room within a
short way, and every label is kept on screen. A label's band and tiles are each edged with a dark
line that sets them apart from units of its player's color, and nothing else of the map is covered;
each count is on a dark badge hanging off its tile's corner, sized to read on a 720p stream. The
count is drawn under every panel and dialog, and labels over a dragged box are drawn 1.3 times as
large. With Alt held, units are picked as the game selects them, and once picked only they are
counted and given bars: dragging a box picks the units in it (drawn while it is dragged, with a
label per player stacked over it counting what it covers), clicking a unit picks it, and
`Ctrl`-clicking or double-clicking one picks every unit its owner has of its kind in view. `Shift`
adds a box or click to what is already picked, and a `Shift`-click on what already is takes it back
out; a plain click on nothing goes back to everything (the DLL turns down the keyboard-layout switch
Windows asks for when Alt and Shift held for such a click are let go). Ctrl and Shift count as they
are held when the button comes up, and Ctrl can be added once the count is up. A player's picked
units in view are one group however far apart they stand, from the frame the button comes up: one
label hung over the middle of the top of them (never over a town hall), which keeps its place and
follows them as any group's does; while `Shift` drags a box onto a pick, what was picked outside
the box is likewise one label per player beside the box's. A pick stays up once Alt is let go,
its labels and bars drawn just as they were, and the count then takes no input at all (no hit
rect, no pointing, no picking), so every click is the game's. A primary-button press the game
itself takes on its view lets the pick go, its labels fading out as they stood: the host reports
each such press with `Shell::game_took_primary_press`, the DLL only for a press it delivered to
BW. A press on the minimap (the watcher moving the view to look at what they picked), a
secondary-button press, or a press an overlay panel takes leaves it up, and so does panning
across ground with none of it in view. Holding Alt again lets the pick go and counts everything in
view afresh; with nothing picked, the count fades out as Alt is let go. The shell forgets the pick
on any frame it is not watching a game. A press or drag on the minimap with Alt held picks nothing
and moves the view there as it does without Alt, where the game would take it for a ping; the host
turns the point into a place on the map from where the minimap last drew the map, which only it
knows for a map that is not square. While Alt holds the count up the shell takes the whole
screen's presses (not the wheel), so picking does not select anything in the game. The host hands over every unit in view with its id, owner, kind,
position, body box, health and shields, in shares of the game view; the DLL reads them from the
game's active list, gives a bar to anything that can be hurt (leaving out turrets, what a unit fires
or lays, spell markers and hallucinations) and counts the same less buildings, larvae and eggs; fog
is not consulted, as it is not for any other panel.

Of these, `A`, `E`, `I`, `M`, `T`, `F`, `H`, `W`, `Q` and `Y` move panels, `Shift+E` switches the
matchup between the bar and the compact scoreboard, `R` (or `` ` ``) takes the dock on
and off screen while `Shift+R` switches it between its two forms, bringing a hidden dock back in
the form it went away in, `G` toggles the
graphs panel like any other panel key while `Shift+G` and `Ctrl+G` step it to the next and previous
measurement, `N` moves the map-control bar but only while a host is reporting one, `C` asks the host
to step through the player perspectives it has recorded for the game, replay or live (`Shift+C` the
other way), but only while it is reporting some, which also gives the minimap's frame a row over its
header with a dropdown for choosing one and toggles for following its camera and showing its
selection and clicks, and `P`, `U`, `D`, `,`, `.` and `L` drive a replay. `V` is still a binding
waiting for its surface. The playback keys are consumed only while a replay's view-model is being
fed, and `L` only in a replay, so anywhere else they stay the game's. The keycap a panel's title row
names its key with is a control as well: clicking it puts the panel away as the key does, and the
dock's table puts the dock away from the keycap on its own title row.

Panel visibility lives in `shell::PanelPrefs`, which is serde-serializable so a host can persist it
per profile. The minimap is a boolean there of its own, because observers routinely keep the
minimap while hiding the rest of the console — which is why the DLL's `console.rs` moves them with
separate calls, `set_console_visible`, `set_minimap_visible` and `set_command_panel_visible`, rather
than one. The selection panel that stands in for the rest of the console is a boolean of its own as
well. `PanelPrefs` also carries
`spoiler_free`, which is a viewing preference rather than a panel: hiding panels with `A` asks
for a clear screen, not for a replay's length to be given away; whether the dock is spelled out
as the control rail, which is one surface in two forms rather than two panels; and `graph_series`
and `graph_per_player`, which are what the one graphs panel is currently about rather than panels of
their own.

**Size.** The overlay is laid out in points, a screen being 972 of them tall
(`kit::pixels::REFERENCE_HEIGHT`) whatever its resolution, so the overlay keeps its share of it: a
point is ten ninths of a pixel at 1080p. A shorter screen than that keeps a point to a pixel and has
fewer of them, and one narrower than 16:10 is scaled down for its width
(`kit::pixels::pixels_per_point`). The player's size (`OptionsView::overlay_size`, one of
`kit::pixels::SIZE_PERCENTS`, picked on the options screen or in the app's settings) multiplies
that, and 100% is the screen's own size exactly. Windows' display scale plays no part: SC:R handles
DPI itself, so Windows never enlarges it, and the overlay follows the game's pixels rather than the
desktop's. A size never takes the screen below `kit::pixels::SMALLEST_SCREEN`, 1280x720 points: a
larger point leaves fewer of them on the screen, and the layout above is made to fit down to a 720p
screen, the panels that give way doing so as they would on one. A size past what a screen has room
for draws the same as the largest that has room (`largest_size_percent`), which the options screen
says in words.

**Native dialog replacements** (`shell::native_dialogs`) are the list of SC:R dialogs the overlay
stands in for: `TimeOut`, `ChatHistory` and `GameMenu`. A host matches a spawning dialog with
`replacement_for(runtime_name)` (case-insensitive), hides it, swallows its events, and tells the shell
with `native_dialog_spawned` / `native_dialog_closed`. Matching is on the name SC:R gives a dialog at
runtime, which is not its template's file name: only `TimeOut` has been captured, so
`CHAT_HISTORY_DIALOG_NAME` and `GAME_MENU_DIALOG_NAME` are `None` and the registry never matches
those two. Filling them in means opening the dialog in a live game and reading the name off that
session's `spawn_dialog:` log line. Until the chat log's name is one of them, the only way to put
that screen in front of a real game is the _Open chat history_ button in the DLL's debug window,
which raises the modal directly (`Shell::open_modal`) with no native dialog behind it.

Dismissing a replacement is not just a matter of leaving the native dialog hidden. SC:R's in-game
menus put the game into a modal state — single-player pause, suspended cursor updates, a restricted
hotkey context — before the dialog spawns, and leave it only when the dialog closes through its own
path. So the shell answers a dismissal with `Intent::CloseNativeDialog`, and the host drives the
dialog's return control (`RETURN_CONTROL_ID`, id -3) the way a click on it would. `TimeOut` is the
exception that raises no modal of its own: the surface standing in for it is the disconnect modal,
which the disconnect status raises and lowers on its own schedule.

The **`overlay-preview` binary** (feature `preview`) is that host. It emulates the way the DLL hosts
egui rather than rendering the overlays into eframe's own context: the overlay gets its own
`egui::Context` at the game's scale, fed hand-built `RawInput`, tessellated, its texture deltas
copied into the host's texture store, and its meshes blitted as `Shape::mesh` into a viewport rect.
That is the pipeline `game/src/bw_scr/draw_overlay.rs` and `draw_inject.rs` run, so the preview also
exercises texture lifetimes, clip rects and draw order — and the knob panel beside it is ordinary
desktop chrome at the OS scale that can never overlap the overlay at any zoom.

## Running it

```bash
pnpm run overlay-preview:watch     # rebuild + relaunch on every save
```

or, from `game/` (so `game/.cargo/config.toml` applies):

```bash
cargo run -p overlay-ui --features preview --bin overlay-preview
```

Pass arguments through the watcher after a `--`, e.g.
`pnpm run overlay-preview:watch -- --backdrop shot.png`.

## Command line

| Flag               | Effect                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--backdrop <png>` | Draws this image behind the overlay instead of the gameplay frame in `backdrops/` (see the README there; also persisted into the knobs).              |
| `--render <dir>`   | Renders every scenario preset at 1280x720, 1600x900, 1920x1080, 2560x1440 and 1280x960 into `<dir>`, prints each path, exits 0. No window is opened.             |
| `--smoke`          | The same renders into a temp directory, printing one summary line. Exits 0 on success and non-zero on any failure, so CI can prove the pipeline runs. |
| `--game-blending`  | Renders blend the way they do in game: straight-alpha colors blended by SC:R's renderer, rather than egui's premultiplied ones.                          |

| `--lang <tag>`     | With `--render`: renders the translated screens (`PSEUDOLOCALE_PRESETS`) in that language (`es`, `ko`, `ru`, `zh-Hans`) instead of every preset in English. |
| `--only <text>`    | With `--render`: keeps only the renders whose file name contains `<text>`, for looking at one screen without rendering them all.                          |
| `--size <percent>` | With `--render`: draws every render at this overlay size, one of `kit::pixels::SIZE_PERCENTS`. File names gain `-size<percent>`.                          |

`--render` and `--smoke` go through a small CPU rasterizer over the tessellated meshes, so they need
neither a GPU nor a window. File names are `<scenario>-<preset>-<width>x<height>.png`, plus a
`-pseudo` pass per translated screen. With `--lang` the name gains the language,
`<scenario>-<preset>-<tag>-<width>x<height>.png`, and a screen that is not in
`PSEUDOLOCALE_PRESETS` is not rendered at all, so add a new translated screen's preset to that list
before checking it in another language.

## Knobs

The left panel holds everything; it is scrollable, resizable, and persisted to
`overlay-preview-knobs.json` next to the built binary on every change and on exit. Every field
defaults independently, so a file written by an older build still loads.

**Emulated screen**

- _Resolution_ — 1280x720, 1600x900, 1920x1080, 2560x1440, 3840x2160 (16:9) and 1024x768, 1280x960,
  1600x1200 (4:3).
- _Scale mode_ — see below.
- _Overlay size_ — the player's size setting, which the options screen also sets.
- _Show reserve guides_ — outlines the regions BW's own HUD owns and overlays must stay out of: the
  348x348 unit minimap square in the bottom-left corner and the 200 unit console band across the
  rest of the bottom edge. A unit is 1px at 1080p, and the screen is 1080 units tall whatever the
  resolution, so the guides do not move with the scale ramp.
- _Backdrop_ — what is drawn behind the overlay, stretched to the emulated screen: the bundled
  gameplay frame (the default, so an overlay is always judged over a real scene), a solid dark fill,
  or a PNG from disk.

**Language**

- _Language_ — which of the five catalogs the overlay resolves its strings against, applied before
  every pass.
- _Pseudolocale_ — draws every string accented and expanded (see Translations above), whatever the
  language is set to.

**Emulated host** — everything the shell reads off the game, as switches: the mode (playing /
observing / replay), whether the game has started, whether BW's chat box is open, whether one of BW's
own dialogs is on top, and how far into the game the simulation is (a knob rather than a clock, so an
offline render of the menu is the same image every time). Under them, one row per registry entry with **spawn** and **close** buttons,
which is exactly what the DLL's dialog hook reports after hiding a dialog — so the modal a
replacement raises, the `Esc` that dismisses it and the close it asks for in return can all be walked
through here. The panel checkboxes and the hotkey listing show what `PanelPrefs` currently holds;
hotkeys typed over the emulated screen move the same state, and where they leave it is persisted.
_Show hit rects_ outlines the rects the shell claims this frame over the blit, so where a click stops
being the game's is visible.

**Scenario** — exactly one overlay is up at a time, matching the game. Each scenario builds the
view-models and the shell draws them, so what is on screen here is composed the way the game
composes it. Each has one-click presets and then per-field knobs: the disconnect overlay's rows
(add/remove, name, state, player color, teammate, elapsed seconds, drop unlocked/requested), its
self notices (reconnecting, disconnected, desynced) and how long that link has been down, whether
the paused simulation takes the player's input, and a live counter tick; the network quality chip's
delay and rollback (or a simulated jittery rollback fed through the chip's own smoothing) and its
spacing against the game's FPS line; the network stats overlay's identity header, per-slot rows,
history strip shapes and event ticker. The **shell** scenario has no screen of its own: it is a
frame for walking the modal stack and the capture policy, with the network-stats panel standing in
as an ambient surface under it. The **chat history** scenario is the log SC:R's own `=` dialog is
replaced by: its knobs deal a synthetic game's lines out by position (how many, whether the scopes
are mixed, whether any are the local player's own, system notices, a line long enough to wrap, a
line carrying BW's color codes), and its _burst new lines_ button appends five at the bottom, which
is how the pinned scroll is judged — the list follows them only if the reader had left it at the
bottom. Selecting the scenario spawns the native dialog it replaces, since that is what raises the
modal. The **playback controls** scenario keeps a fake replay behind the plate — a clock that runs at
whatever speed the plate last asked for, that a seek moves and a pause stops — because a seek that
went nowhere would prove nothing about whether the playhead follows the pointer; its knobs are the
replay's length, where playback starts, the speed it was recorded at, the rung it starts on, and
whether the game reports a seek still in flight. Selecting it moves the emulated host to replay
mode, which is the only mode the plate exists in. The **observer panels** scenario runs a fake game
behind the panel set, because panels that report on a game cannot be judged against numbers that
never move: banks rise and fall, supply climbs and production rows fill and restart, all as a pure
function of game time, so an offline render of the same second is the same image every time. In a
replay it shares the playback controls' clock, since a bar and a plate that disagreed about how far into
the game it is would be reporting on two different games. Its knobs are where the clock starts, how
many players the game has (split down the middle into two sides, which is what walks the matchup bar
through its three forms), each player's race and whether they picked it at random, whether the left
player is over their supply cap,
whether they all carry the longest names the game allows, how many entries each production row
holds, how many of the ten number keys each player has a group on, how many units the watcher has
selected and whether that selection is instead a building part way through a unit, a transport
with an army inside it or a building still going up, and whether the game reports map control at
all — the real one does not yet, so that switch is how the bar's absence is judged. Its presets are
each of its three screens — minimal, everything, and everything with the game's console hidden — at
each of `1v1`, `2v2`, `3v3` and `4v4`, plus three duels on the analyst's screen that put the
selection panel into its producing, its loaded and its under-construction readings, and the panels
answer a vision toggle and a production click the way the game would. Production tiles draw their
atlas frame's number, since only the game DLL can reach the icons themselves. Clicks the overlay reports back (the disconnect Drop and Leave buttons, the
production selection) are logged under the knobs.

The **kitchen sink** is not a screen the game shows. It lays the whole kit out at once — a tier-0
panel, a tier-1 panel, a tier-2 dialog, every type style with Korean, Simplified Chinese and Russian
samples, the color swatches, the plots and bars, a hold-to-confirm with a live readout, and a panel
with entrance and exit motion — so a change to a token, a face or a widget can be judged against
everything it touches, at the resolutions the game runs at. Its knobs are the dialog, the disabled
state, the animated panel, and the emulated screen's overlay size passed through for comparison.

A status line under the viewport reads out the preset, the resolved `pixels_per_point`, the logical
screen size in points, the blit scale, whether the overlay's context wants pointer or keyboard input
this frame, the shell's pointer and keyboard capture, and which modal owns the screen.

## Scale modes

The game derives `pixels_per_point` from its render target's size, so that one point is one design
unit and the overlay tracks the display rather than the OS DPI, and multiplies it by the overlay
size (see **Size**). Both preview modes reproduce that derivation and differ only in which pixel
height they feed it:

- **match window** (default) takes the on-screen viewport's own physical pixel height, so every
  glyph is rasterized once at exactly the size it is displayed at and the blit is a 1:1 pixel copy.
  The resolution preset then only fixes the aspect ratio. This is the mode to judge how text looks.
- **emulate resolution** takes the preset's pixel height, so layout is exactly what that resolution
  produces. The blit resamples to whatever size the window gives it, which softens text. This is the
  mode to check that a panel fits at 1280x720 or does not get lost at 4K. Offline renders always use
  it, since there is no window to match.

## Input

The host forwards its own frame events to the overlay's context, translated into the emulated
screen's coordinates:

- Pointer events go through while the pointer is over the emulated screen, and keep going through
  after it leaves as long as a primary press that started inside is still held, so a drag off the
  edge neither breaks nor leaves a button stuck down. Leaving without a held button sends one
  `PointerGone`.
- Keyboard, text and wheel events go through only while the emulated screen has focus, which it
  takes when a primary press lands inside it and loses when one lands outside. That keeps typing in
  a knob field out of the overlay.
- A keypress nothing focused wants is offered to the shell before the overlay's context sees it,
  the way the DLL's window proc offers it, and what the shell consumes never reaches the emulated
  game.
- Clipboard and IME events are never forwarded, matching the DLL, which translates neither.
