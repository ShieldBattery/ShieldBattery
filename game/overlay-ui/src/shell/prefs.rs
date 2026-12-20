//! The watcher's panel preferences: which ambient panels are on screen, which form the dock is in,
//! what the graphs plot, and whether a replay's outcome is kept quiet.

use egui::Modifiers;
use serde::{Deserialize, Serialize};

use super::hotkeys::{Action, Hotkeys};
use crate::observer::{GraphSeries, TimelineFilter};

/// One ambient panel, as a hotkey names it.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum Panel {
    /// The matchup bar: who is playing, and what they are sitting on.
    Matchup,
    /// The map-control bar.
    MapControl,
    /// The economy panel.
    Economy,
    /// The resources panel.
    Resources,
    /// The military panel.
    Military,
    /// The graphs panel.
    Graphs,
    /// The timeline feed.
    Timeline,
    /// The production panel.
    Production,
    /// The control groups panel.
    ControlGroups,
    /// The selection panel, which stands in for the console's own.
    Selection,
    /// BW's own minimap.
    Minimap,
    /// The replay playback controls.
    PlaybackControls,
    /// The observer dock, from which every other panel here is reached without a key.
    Dock,
}

impl Panel {
    /// Every panel, in the order the dock lists them: the surfaces that report on the game, from
    /// the top of the screen down, then the game's own minimap, then the controls.
    pub const ALL: [Panel; 13] = [
        Panel::Matchup,
        Panel::MapControl,
        Panel::Economy,
        Panel::Resources,
        Panel::Military,
        Panel::Graphs,
        Panel::Timeline,
        Panel::Production,
        Panel::ControlGroups,
        Panel::Selection,
        Panel::Minimap,
        Panel::PlaybackControls,
        Panel::Dock,
    ];

    /// The key a panel's header names: the one that toggles it pressed on its own.
    pub fn key_label(self) -> Option<String> {
        Hotkeys::defaults()
            .bare_key(self.action())
            .map(str::to_string)
    }

    /// The action that toggles this panel, which is also where its keycap comes from.
    pub fn action(self) -> Action {
        match self {
            Panel::Matchup => Action::ToggleMatchup,
            Panel::MapControl => Action::ToggleMapControl,
            Panel::Economy => Action::ToggleEconomy,
            Panel::Resources => Action::ToggleResources,
            Panel::Military => Action::ToggleMilitary,
            Panel::Graphs => Action::ToggleGraphs,
            Panel::Timeline => Action::ToggleTimeline,
            Panel::Production => Action::ToggleProduction,
            Panel::ControlGroups => Action::ToggleControlGroups,
            Panel::Selection => Action::ToggleSelection,
            Panel::Minimap => Action::ToggleMinimap,
            Panel::PlaybackControls => Action::TogglePlaybackControls,
            Panel::Dock => Action::ToggleDock,
        }
    }

    /// The panel `action` toggles, for the actions that toggle one.
    pub(super) fn for_action(action: Action) -> Option<Panel> {
        Panel::ALL
            .into_iter()
            .find(|panel| panel.action() == action)
    }

    pub fn label(self) -> &'static str {
        match self {
            Panel::Matchup => "matchup",
            Panel::MapControl => "map control",
            Panel::Economy => "economy",
            Panel::Resources => "resources",
            Panel::Military => "military",
            Panel::Graphs => "graphs",
            Panel::Timeline => "timeline",
            Panel::Production => "production",
            Panel::ControlGroups => "control groups",
            Panel::Selection => "selection",
            Panel::Minimap => "minimap",
            Panel::PlaybackControls => "playback controls",
            Panel::Dock => "dock",
        }
    }
}

/// What the player wants of the overlay: which ambient panels are on screen, and whether it keeps
/// a replay's outcome to itself.
///
/// Independent booleans rather than named sets of them: a watcher's screen is whatever mix of
/// surfaces they built up one key at a time. Serializable so a host can persist the set per
/// profile. A watcher never gets SC:R's own console back: the bottom panels stand where it was, and
/// the minimap they keep of it is a panel of its own.
#[derive(Copy, Clone, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct PanelPrefs {
    pub matchup: bool,
    /// Whether the matchup is read from the compact scoreboard in the top-right corner rather than
    /// from the bar across the top edge, with the corner cards a game too big for the bar gets. Not
    /// a panel: it is which form the one matchup surface takes.
    pub compact_scoreboard: bool,
    pub map_control: bool,
    pub economy: bool,
    pub resources: bool,
    pub military: bool,
    pub graphs: bool,
    pub timeline: bool,
    pub production: bool,
    pub control_groups: bool,
    pub selection: bool,
    pub minimap: bool,
    /// Also read as `transport`, the key settings written by older builds hold it under.
    #[serde(alias = "transport")]
    pub playback_controls: bool,
    /// Whether the observer dock is on screen.
    pub dock: bool,
    /// Whether the dock spells its rows out as the table. Not a panel of its own: it is one
    /// surface in two forms, and which of them a watcher left it in is worth remembering.
    pub dock_expanded: bool,
    /// Whether every surface withholds what gives a replay's outcome away — its length, and how far
    /// through it playback is. Not a panel, so hiding every panel does not quietly switch it off:
    /// a viewer who asked not to be told how long a game runs has not asked for a tidier screen.
    pub spoiler_free: bool,
    /// Which measurement the graphs panel is plotting. Not a panel either: it is what the one
    /// panel is currently about, and a watcher who left it on income expects income back.
    pub graph_series: GraphSeries,
    /// Whether the graphs panel plots a team game's players rather than the sides they are on.
    /// Sides by default: in a team game the question is which side is ahead, and four lines answer
    /// that only once the watcher has added them up themselves.
    pub graph_per_player: bool,
    /// Which sorts of event the timeline lists. Flattened, as everything here is saved as a switch
    /// or a name: the app that keeps these for the game takes nothing nested.
    #[serde(flatten)]
    pub timeline_filter: TimelineFilter,
    /// The panels other than the dock that the all-panels control last hid and brings back next.
    /// Kept for the game rather than saved: a watcher who leaves with panels hidden keeps them
    /// hidden on return, and the key then brings back the default panels without changing the dock.
    #[serde(skip)]
    pub hidden_by_all: Option<PanelSet>,
}

/// How the matchup is on screen: as one of its two forms, or not at all. One choice of three
/// rather than a switch and a form, since the form of a matchup nobody can see is not a thing a
/// watcher picks.
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub enum MatchupStyle {
    /// The bar across the top edge, with the corner cards a game too big for it gets.
    Bar,
    /// The compact scoreboard in the top-right corner.
    Compact,
    Off,
}

impl MatchupStyle {
    pub const ALL: [MatchupStyle; 3] =
        [MatchupStyle::Bar, MatchupStyle::Compact, MatchupStyle::Off];
}

/// Some of the panels, as one bit per entry of [`Panel::ALL`].
#[derive(Copy, Clone, PartialEq, Eq, Debug, Default)]
pub struct PanelSet(u16);

impl PanelSet {
    fn bit(panel: Panel) -> u16 {
        let index = Panel::ALL
            .iter()
            .position(|&entry| entry == panel)
            .unwrap_or(0);
        1 << index
    }

    pub fn contains(self, panel: Panel) -> bool {
        self.0 & PanelSet::bit(panel) != 0
    }

    pub(crate) fn insert(&mut self, panel: Panel) {
        self.0 |= PanelSet::bit(panel);
    }

    fn is_empty(self) -> bool {
        self.0 == 0
    }
}

impl Default for PanelPrefs {
    fn default() -> PanelPrefs {
        // A first-time watcher starts on the least that still tells the game: who is playing and
        // how they stand, the map, what each player has grouped to fight with, and what the watcher
        // clicks on (the selection panel shows only while something is selected). The dock lists
        // every other panel with its key, and whatever the watcher turns on is remembered for their
        // next game.
        PanelPrefs {
            matchup: true,
            compact_scoreboard: true,
            map_control: false,
            economy: false,
            resources: false,
            military: false,
            graphs: false,
            timeline: false,
            production: false,
            control_groups: true,
            selection: true,
            minimap: true,
            playback_controls: true,
            dock: true,
            dock_expanded: false,
            spoiler_free: false,
            graph_series: GraphSeries::ArmyValue,
            graph_per_player: false,
            timeline_filter: TimelineFilter::default(),
            hidden_by_all: None,
        }
    }
}

impl PanelPrefs {
    pub fn shown(&self, panel: Panel) -> bool {
        match panel {
            Panel::Matchup => self.matchup,
            Panel::MapControl => self.map_control,
            Panel::Economy => self.economy,
            Panel::Resources => self.resources,
            Panel::Military => self.military,
            Panel::Graphs => self.graphs,
            Panel::Timeline => self.timeline,
            Panel::Production => self.production,
            Panel::ControlGroups => self.control_groups,
            Panel::Selection => self.selection,
            Panel::Minimap => self.minimap,
            Panel::PlaybackControls => self.playback_controls,
            Panel::Dock => self.dock,
        }
    }

    pub fn set(&mut self, panel: Panel, shown: bool) {
        match panel {
            Panel::Matchup => self.matchup = shown,
            Panel::MapControl => self.map_control = shown,
            Panel::Economy => self.economy = shown,
            Panel::Resources => self.resources = shown,
            Panel::Military => self.military = shown,
            Panel::Graphs => self.graphs = shown,
            Panel::Timeline => self.timeline = shown,
            Panel::Production => self.production = shown,
            Panel::ControlGroups => self.control_groups = shown,
            Panel::Selection => self.selection = shown,
            Panel::Minimap => self.minimap = shown,
            Panel::PlaybackControls => self.playback_controls = shown,
            Panel::Dock => self.dock = shown,
        }
    }

    pub fn toggle(&mut self, panel: Panel) {
        self.set(panel, !self.shown(panel));
    }

    /// The panels on screen.
    pub fn shown_set(&self) -> PanelSet {
        let mut set = PanelSet::default();
        for panel in Panel::ALL {
            if self.shown(panel) {
                set.insert(panel);
            }
        }
        set
    }

    /// Carries out the all-panels button or key, hiding and restoring every panel except the dock.
    ///
    /// The dock's visibility stays unchanged so a visible dock remains available to restore the
    /// panels. With any other panel on screen, it hides and remembers that set. Otherwise it brings
    /// back what it last hid, or the default panels if it hid nothing.
    pub fn toggle_all(&mut self) {
        let shown = self.toggleable_set();
        if shown.is_empty() {
            let restore = self
                .hidden_by_all
                .take()
                .unwrap_or_else(|| PanelPrefs::default().toggleable_set());
            for panel in Panel::ALL.into_iter().filter(|&panel| panel != Panel::Dock) {
                self.set(panel, restore.contains(panel));
            }
        } else {
            for panel in Panel::ALL.into_iter().filter(|&panel| panel != Panel::Dock) {
                self.set(panel, false);
            }
            self.hidden_by_all = Some(shown);
        }
    }

    /// The visible panels affected by the all-panels button and key.
    fn toggleable_set(&self) -> PanelSet {
        let mut set = PanelSet::default();
        for panel in Panel::ALL {
            if panel != Panel::Dock && self.shown(panel) {
                set.insert(panel);
            }
        }
        set
    }

    /// Whether the all-panels button and key have any visible panels to hide.
    pub fn any_toggleable_shown(&self) -> bool {
        Panel::ALL
            .into_iter()
            .any(|panel| panel != Panel::Dock && self.shown(panel))
    }

    /// How the matchup is on screen.
    pub fn matchup_style(&self) -> MatchupStyle {
        match (self.matchup, self.compact_scoreboard) {
            (false, _) => MatchupStyle::Off,
            (true, false) => MatchupStyle::Bar,
            (true, true) => MatchupStyle::Compact,
        }
    }

    /// Puts the matchup on screen as `style`. Turning it off keeps the form it was in, which is
    /// the one the matchup key brings back.
    pub fn set_matchup_style(&mut self, style: MatchupStyle) {
        match style {
            MatchupStyle::Off => self.matchup = false,
            MatchupStyle::Bar | MatchupStyle::Compact => {
                self.matchup = true;
                self.compact_scoreboard = style == MatchupStyle::Compact;
            }
        }
    }

    /// Carries out the matchup key: on its own it takes the matchup off screen and back, and with
    /// `Shift` it switches between the bar and the compact scoreboard.
    ///
    /// A form the watcher cannot see has not changed as far as they are concerned, so the chord
    /// shows a hidden matchup rather than answering with nothing.
    pub(super) fn matchup_key(&mut self, modifiers: Modifiers) {
        if modifiers.shift {
            self.compact_scoreboard = !self.compact_scoreboard;
            self.matchup = true;
        } else {
            self.toggle(Panel::Matchup);
        }
    }

    /// Carries out the graphs key: on its own it toggles the panel like any other panel key, with
    /// `Shift` it steps the panel to the next measurement, and with `Ctrl` to the previous one.
    ///
    /// A step shows a hidden panel as well, because a measurement the watcher cannot see has not
    /// changed as far as they are concerned.
    pub(super) fn graphs_key(&mut self, modifiers: Modifiers) {
        if modifiers.ctrl {
            self.graph_series = self.graph_series.previous();
            self.graphs = true;
        } else if modifiers.shift {
            self.graph_series = self.graph_series.next();
            self.graphs = true;
        } else {
            self.toggle(Panel::Graphs);
        }
    }

    /// Carries out the dock key: on its own it takes the dock off screen and back, and with `Shift`
    /// it switches the dock on screen between its two forms.
    ///
    /// A hidden dock comes back in the form it went away in, with or without `Shift`: that is the
    /// form the watcher last saw, and one changed while they could not see it would come back as
    /// something they had not asked for.
    pub(super) fn dock_key(&mut self, modifiers: Modifiers) {
        if modifiers.shift && self.dock {
            self.dock_expanded = !self.dock_expanded;
        } else {
            self.toggle(Panel::Dock);
        }
    }
}

#[cfg(test)]
mod tests {
    use egui::{Key, Modifiers};

    use super::*;
    use crate::shell::test_support::*;
    use crate::shell::{HostFrame, Mode, Shell};

    #[test]
    fn panel_hotkeys_toggle_their_panel_while_spectating() {
        let mut shell = spectating_shell();
        type IsShown = fn(&PanelPrefs) -> bool;
        let panels: [(Key, IsShown); 5] = [
            (Key::W, |prefs| prefs.selection),
            (Key::Q, |prefs| prefs.minimap),
            (Key::E, |prefs| prefs.matchup),
            (Key::R, |prefs| prefs.dock),
            (Key::F, |prefs| prefs.production),
        ];
        for (key, is_shown) in panels {
            let was_shown = is_shown(shell.panel_prefs());
            assert!(shell.key_pressed(key, Modifiers::NONE));
            assert_ne!(
                is_shown(shell.panel_prefs()),
                was_shown,
                "{key:?} moved nothing"
            );
        }
    }

    #[test]
    fn all_panels_hides_whatever_is_shown_and_brings_back_just_that() {
        let mut shell = spectating_shell();
        shell.set_panel_prefs(PanelPrefs {
            economy: true,
            graphs: true,
            ..PanelPrefs::default()
        });
        let before = shell.panel_prefs().shown_set();
        assert!(shell.key_pressed(Key::A, Modifiers::NONE));
        let mut dock_only = PanelSet::default();
        dock_only.insert(Panel::Dock);
        assert_eq!(shell.panel_prefs().shown_set(), dock_only);
        assert!(shell.key_pressed(Key::A, Modifiers::NONE));
        assert_eq!(shell.panel_prefs().shown_set(), before);

        // Whatever came on since the last press is what the next one hides, and all it brings
        // back: a panel shown on a clear screen becomes the set.
        assert!(shell.key_pressed(Key::A, Modifiers::NONE));
        assert!(shell.key_pressed(Key::T, Modifiers::NONE));
        assert!(shell.key_pressed(Key::A, Modifiers::NONE));
        assert!(shell.key_pressed(Key::A, Modifiers::NONE));
        assert!(shell.panel_prefs().timeline);
        assert!(!shell.panel_prefs().economy);
    }

    #[test]
    fn all_panels_on_a_clear_screen_with_nothing_hidden_brings_back_the_defaults() {
        let mut shell = spectating_shell();
        let mut cleared = PanelPrefs::default();
        for panel in Panel::ALL {
            cleared.set(panel, false);
        }
        shell.set_panel_prefs(cleared);
        assert!(shell.key_pressed(Key::A, Modifiers::NONE));
        assert_eq!(
            shell.panel_prefs().shown_set(),
            PanelPrefs {
                dock: false,
                ..PanelPrefs::default()
            }
            .shown_set()
        );
    }

    #[test]
    fn all_panels_keeps_dock_changes_independent_of_the_saved_layout() {
        for dock in [false, true] {
            let mut prefs = PanelPrefs {
                dock,
                economy: true,
                graphs: true,
                ..PanelPrefs::default()
            };
            let before = prefs.toggleable_set();
            prefs.toggle_all();
            assert_eq!(prefs.dock, dock);
            assert!(!prefs.playback_controls);
            assert!(!prefs.any_toggleable_shown());
            assert!(!prefs.hidden_by_all.unwrap().contains(Panel::Dock));

            prefs.toggle(Panel::Dock);
            prefs.toggle_all();
            assert_eq!(prefs.dock, !dock);
            assert_eq!(prefs.toggleable_set(), before);
        }
    }

    #[test]
    fn playback_controls_alone_are_hidden_and_restored_by_all_panels() {
        let mut prefs = PanelPrefs::default();
        for panel in Panel::ALL {
            prefs.set(
                panel,
                matches!(panel, Panel::Dock | Panel::PlaybackControls),
            );
        }
        assert!(prefs.any_toggleable_shown());
        prefs.toggle_all();
        assert!(!prefs.any_toggleable_shown());
        assert!(prefs.dock);
        prefs.toggle_all();
        assert!(prefs.playback_controls);
        assert!(!prefs.matchup);
        assert!(prefs.dock);
    }

    /// The app that saves these takes switches and names alone, and turns down the whole set for
    /// one value that is neither.
    #[test]
    fn what_is_saved_is_flat() {
        let saved = serde_json::to_value(PanelPrefs::default()).unwrap();
        for (key, value) in saved.as_object().unwrap() {
            assert!(value.is_boolean() || value.is_string(), "{key} is {value}");
        }
    }

    #[test]
    fn the_timelines_filter_is_saved_and_starts_out_listing_everything() {
        let prefs = PanelPrefs {
            timeline_filter: TimelineFilter {
                upgrades: false,
                ..TimelineFilter::default()
            },
            ..PanelPrefs::default()
        };
        let saved = serde_json::to_value(prefs).unwrap();
        assert_eq!(serde_json::from_value::<PanelPrefs>(saved).unwrap(), prefs);

        let without = serde_json::json!({ "timeline": true, "graph_series": "Supply" });
        let read = serde_json::from_value::<PanelPrefs>(without);
        assert_eq!(read.unwrap().timeline_filter, TimelineFilter::default());
    }

    #[test]
    fn the_graphs_key_toggles_the_panel_and_keeps_its_measurement() {
        let mut shell = spectating_shell();
        shell.set_panel_prefs(PanelPrefs {
            graphs: false,
            graph_series: GraphSeries::Supply,
            ..PanelPrefs::default()
        });

        assert!(shell.key_pressed(Key::G, Modifiers::NONE));
        assert!(shell.panel_prefs().graphs);
        assert!(shell.key_pressed(Key::G, Modifiers::NONE));
        assert!(!shell.panel_prefs().graphs);
        assert_eq!(shell.panel_prefs().graph_series, GraphSeries::Supply);
    }

    #[test]
    fn the_graphs_chords_step_the_measurement_both_ways() {
        let mut shell = spectating_shell();
        let shift = Modifiers {
            shift: true,
            ..Modifiers::NONE
        };
        let ctrl = Modifiers {
            ctrl: true,
            command: true,
            ..Modifiers::NONE
        };
        shell.set_panel_prefs(PanelPrefs {
            graphs: false,
            graph_series: GraphSeries::Income,
            ..PanelPrefs::default()
        });

        // A step from a hidden panel shows it on the measurement it stepped to.
        assert!(shell.key_pressed(Key::G, shift));
        assert!(shell.panel_prefs().graphs);
        assert_eq!(shell.panel_prefs().graph_series, GraphSeries::Income.next());

        assert!(shell.key_pressed(Key::G, ctrl));
        assert!(shell.key_pressed(Key::G, ctrl));
        assert!(shell.panel_prefs().graphs);
        assert_eq!(
            shell.panel_prefs().graph_series,
            GraphSeries::Income.previous()
        );
    }

    #[test]
    fn the_stats_wings_answer_their_own_keys() {
        let mut shell = spectating_shell();
        type IsShown = fn(&PanelPrefs) -> bool;
        let wings: [(Key, IsShown); 4] = [
            (Key::I, |prefs| prefs.economy),
            (Key::S, |prefs| prefs.resources),
            (Key::M, |prefs| prefs.military),
            (Key::T, |prefs| prefs.timeline),
        ];
        for (key, is_shown) in wings {
            let was_shown = is_shown(shell.panel_prefs());
            assert!(shell.key_pressed(key, Modifiers::NONE));
            assert_ne!(
                is_shown(shell.panel_prefs()),
                was_shown,
                "{key:?} moved nothing"
            );
        }
    }

    #[test]
    fn the_centred_bottom_panels_answer_their_own_keys() {
        let mut shell = spectating_shell();
        type IsShown = fn(&PanelPrefs) -> bool;
        let stack: [(Key, IsShown); 3] = [
            (Key::F, |prefs| prefs.production),
            (Key::H, |prefs| prefs.control_groups),
            (Key::W, |prefs| prefs.selection),
        ];
        for (key, is_shown) in stack {
            let was_shown = is_shown(shell.panel_prefs());
            assert!(shell.key_pressed(key, Modifiers::NONE));
            assert_ne!(
                is_shown(shell.panel_prefs()),
                was_shown,
                "{key:?} moved nothing"
            );
        }
    }

    #[test]
    fn every_panel_is_reached_by_the_action_that_names_it() {
        for panel in Panel::ALL {
            assert_eq!(
                Panel::for_action(panel.action()),
                Some(panel),
                "{panel:?} and its action disagree"
            );
        }
    }

    #[test]
    fn the_dock_key_moves_the_dock_and_nothing_else() {
        let mut shell = spectating_shell();
        assert!(shell.key_pressed(Key::Backtick, Modifiers::NONE));
        assert!(!shell.panel_prefs().dock);
        assert!(shell.panel_prefs().matchup);
        assert!(shell.key_pressed(Key::Backtick, Modifiers::NONE));
        assert!(shell.panel_prefs().dock);
    }

    #[test]
    fn the_dock_chord_changes_its_form_and_brings_a_hidden_dock_back_as_it_was() {
        let mut shell = spectating_shell();
        let shift = Modifiers {
            shift: true,
            ..Modifiers::NONE
        };
        assert!(!shell.panel_prefs().dock_expanded);
        assert!(shell.key_pressed(Key::Backtick, shift));
        assert!(shell.panel_prefs().dock_expanded);
        assert!(shell.panel_prefs().dock);

        shell.set_panel_prefs(PanelPrefs {
            dock: false,
            dock_expanded: true,
            ..PanelPrefs::default()
        });
        assert!(shell.key_pressed(Key::Backtick, shift));
        assert!(shell.panel_prefs().dock_expanded);
        assert!(shell.panel_prefs().dock);
        assert!(shell.key_pressed(Key::Backtick, shift));
        assert!(!shell.panel_prefs().dock_expanded);
        assert!(shell.panel_prefs().dock);
    }

    #[test]
    fn the_matchup_chord_switches_its_form_and_brings_it_back_to_be_seen() {
        let mut shell = spectating_shell();
        let shift = Modifiers {
            shift: true,
            ..Modifiers::NONE
        };
        assert!(shell.panel_prefs().compact_scoreboard);
        assert!(shell.key_pressed(Key::E, shift));
        assert!(!shell.panel_prefs().compact_scoreboard);
        assert!(shell.panel_prefs().matchup);

        shell.set_panel_prefs(PanelPrefs {
            matchup: false,
            ..PanelPrefs::default()
        });
        assert!(shell.key_pressed(Key::E, shift));
        assert!(!shell.panel_prefs().compact_scoreboard);
        assert!(shell.panel_prefs().matchup);

        // The key on its own still only takes the matchup off screen, whichever form it is in.
        assert!(shell.key_pressed(Key::E, Modifiers::NONE));
        assert!(!shell.panel_prefs().matchup);
        assert!(!shell.panel_prefs().compact_scoreboard);
    }

    #[test]
    fn turning_the_matchup_off_keeps_the_style_its_key_brings_back() {
        let mut shell = spectating_shell();
        let mut prefs = *shell.panel_prefs();
        for style in MatchupStyle::ALL {
            prefs.set_matchup_style(style);
            assert_eq!(prefs.matchup_style(), style);
        }
        prefs.set_matchup_style(MatchupStyle::Bar);
        prefs.set_matchup_style(MatchupStyle::Off);
        shell.set_panel_prefs(prefs);
        assert!(shell.key_pressed(Key::E, Modifiers::NONE));
        assert_eq!(shell.panel_prefs().matchup_style(), MatchupStyle::Bar);
    }

    #[test]
    fn spoiler_free_belongs_to_replays_and_survives_hiding_every_panel() {
        let mut shell = spectating_shell();
        assert!(shell.key_pressed(Key::L, Modifiers::NONE));
        assert!(shell.panel_prefs().spoiler_free);
        // Hiding every panel is a request for a clear screen, not for the outcome to be given away.
        let mut every_panel = *shell.panel_prefs();
        for panel in Panel::ALL {
            every_panel.set(panel, true);
        }
        shell.set_panel_prefs(every_panel);
        assert!(shell.key_pressed(Key::A, Modifiers::NONE));
        assert!(shell.panel_prefs().spoiler_free);
        assert!(!shell.panel_prefs().playback_controls);

        let mut observing = Shell::new();
        observing.set_host(&HostFrame {
            mode: Mode::Observing,
            game_started: true,
            native_textbox_open: false,
            native_dialog_open: false,
            native_menu_open: false,
            game_seconds: 0,
            pause_control: None,
            minimap_rect: None,
        });
        assert!(!observing.key_pressed(Key::L, Modifiers::NONE));
        assert!(!observing.panel_prefs().spoiler_free);
    }

    fn saved_prefs(spoiler_free: bool) -> PanelPrefs {
        PanelPrefs {
            spoiler_free,
            ..PanelPrefs::default()
        }
    }

    #[test]
    fn a_held_spoiler_free_launch_is_on_over_loaded_prefs_in_either_order() {
        let mut forced_first = spectating_shell();
        forced_first.start_spoiler_free();
        forced_first.set_panel_prefs(saved_prefs(false));
        assert!(forced_first.panel_prefs().spoiler_free);
        assert!(!forced_first.panel_prefs_to_save().spoiler_free);

        let mut loaded_first = spectating_shell();
        loaded_first.set_panel_prefs(saved_prefs(false));
        loaded_first.start_spoiler_free();
        assert!(loaded_first.panel_prefs().spoiler_free);
        assert!(!loaded_first.panel_prefs_to_save().spoiler_free);
    }

    #[test]
    fn revealing_in_a_held_spoiler_free_launch_saves_nothing_new() {
        let mut shell = spectating_shell();
        shell.set_panel_prefs(saved_prefs(false));
        shell.start_spoiler_free();
        let saved = shell.panel_prefs_to_save();

        assert!(shell.key_pressed(Key::L, Modifiers::NONE));
        assert!(!shell.panel_prefs().spoiler_free);
        assert_eq!(shell.panel_prefs_to_save(), saved);
        assert!(shell.key_pressed(Key::L, Modifiers::NONE));
        assert!(shell.panel_prefs().spoiler_free);
        assert_eq!(shell.panel_prefs_to_save(), saved);
    }

    #[test]
    fn a_reveal_in_a_held_launch_saves_a_watcher_choice_of_spoiler_free_on() {
        let mut shell = spectating_shell();
        shell.set_panel_prefs(saved_prefs(true));
        shell.start_spoiler_free();
        assert!(shell.key_pressed(Key::L, Modifiers::NONE));
        assert!(!shell.panel_prefs().spoiler_free);
        assert!(shell.panel_prefs_to_save().spoiler_free);
    }

    #[test]
    fn other_prefs_changed_in_a_held_launch_are_saved_with_the_watchers_choice() {
        let mut shell = spectating_shell();
        shell.set_panel_prefs(saved_prefs(false));
        shell.start_spoiler_free();
        let timeline = shell.panel_prefs().timeline;
        assert!(shell.key_pressed(Key::T, Modifiers::NONE));

        let to_save = shell.panel_prefs_to_save();
        assert_ne!(to_save.timeline, timeline);
        assert!(!to_save.spoiler_free);
        assert!(shell.panel_prefs().spoiler_free);
    }

    #[test]
    fn loading_prefs_again_in_a_held_launch_keeps_the_hold_and_a_reveal() {
        let mut shell = spectating_shell();
        shell.start_spoiler_free();
        shell.set_panel_prefs(saved_prefs(false));
        assert!(shell.panel_prefs().spoiler_free);

        shell.set_panel_prefs(saved_prefs(true));
        assert!(shell.panel_prefs().spoiler_free);
        assert!(shell.panel_prefs_to_save().spoiler_free);

        assert!(shell.key_pressed(Key::L, Modifiers::NONE));
        shell.set_panel_prefs(saved_prefs(false));
        assert!(!shell.panel_prefs().spoiler_free);
        assert!(!shell.panel_prefs_to_save().spoiler_free);
    }

    #[test]
    fn without_a_hold_the_prefs_to_save_are_the_live_prefs() {
        let mut shell = spectating_shell();
        shell.set_panel_prefs(saved_prefs(false));
        assert!(shell.key_pressed(Key::L, Modifiers::NONE));
        assert!(shell.panel_prefs().spoiler_free);
        assert_eq!(shell.panel_prefs_to_save(), *shell.panel_prefs());
    }

    #[test]
    fn playback_controls_hidden_under_their_old_name_stay_hidden() {
        let saved: PanelPrefs = serde_json::from_str(r#"{"transport":false}"#).unwrap();
        assert!(!saved.playback_controls);
    }
}
