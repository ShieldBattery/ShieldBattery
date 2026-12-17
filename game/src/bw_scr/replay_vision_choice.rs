//! The replay visions the viewer chose, kept through SC:R starting a replay over and through
//! keyframe restores.
//!
//! Which players' vision a replay shows lives in SC:R globals, `replay_visions` and
//! `local_visions` with `minimap_tile_vision_mask` kept in step with them, and SC:R changes them
//! on its own in two ways: it turns every vision back on
//! when it starts a replay over for a seek, and it takes a player's vision away when they leave.
//! The globals alone can't tell either change from the viewer's own, so the viewer's choice is kept
//! here as the visions they turned off, and given back once a replay that started over steps again.
//! That is before it plays or fast-forwards anywhere, so a player who left after the seek's target
//! is back in the game there with their vision, and loses it again as the replay reaches their
//! leave.
//!
//! The globals are outside the keyframes a replay seeks back and forth with, so restoring one
//! leaves them as they were at the frame the seek started from. A restore sets them the way a
//! replay that started over would have them at the restored frame: every player who hasn't left by
//! then, which SC:R marks on the player's slot type as it takes their vision away, less the visions
//! the viewer turned off.
//!
//! A first-person perspective shows the replay through its player's vision without that becoming
//! the viewer's choice: the choice is kept as it was underneath, and is what a seek gives back and
//! what is shown again once the perspective's vision isn't.

use crate::bw::Bw;
use crate::game_thread;

use super::BwScr;
use super::draw_overlay::PerspectiveVision;

/// The slot types SC:R gives a human and a computer player as they leave or are defeated, when it
/// also takes their replay vision away.
const LEFT_PLAYER_TYPES: [u8; 2] = [10, 11];

/// The visions the viewer turned off, and whether a replay that started over still needs them back.
pub struct ReplayVisionChoice {
    /// The players whose vision the viewer turned off, a bit per player: on the Vision panel, or
    /// through the overlay's guess at the replay's start that they only watch.
    off: u8,
    /// The entire-map setting, once the viewer explicitly chooses it. Until then SC:R owns it.
    show_entire_map: Option<bool>,
    /// The selected player visions while SC:R's globals show the entire map.
    entire_map_players: Option<u8>,
    /// Whether the replay is starting over for a seek and still has to be given the choice back.
    restore_after_restart: bool,
    /// While a perspective's vision is shown in place of the choice: whether the entire map was
    /// shown when it took over.
    under_perspective: Option<bool>,
}

impl ReplayVisionChoice {
    pub fn new() -> Self {
        Self {
            off: 0,
            show_entire_map: None,
            entire_map_players: None,
            restore_after_restart: false,
            under_perspective: None,
        }
    }

    /// The viewer changed the visions shown from `shown` to `chosen`.
    fn note_change(&mut self, shown: u8, chosen: u8) {
        self.off = (self.off | (shown & !chosen)) & !(chosen & !shown);
    }

    /// The overlay turned the visions of `off` off on its guess that those players only watch,
    /// and the visions of `on` back on as they got units.
    ///
    /// Told apart from [`Self::note_change`], which only sees what changes on screen: under a
    /// perspective's vision a guess can leave the screen as it is and still has to be part of the
    /// choice shown once the perspective's vision isn't.
    pub(super) fn note_guess(&mut self, off: u8, on: u8) {
        self.off = (self.off | off) & !on;
    }

    pub(super) fn note_entire_map_change(&mut self, show: bool) {
        self.show_entire_map = Some(show);
    }

    /// The selected player visions, less any SC:R took away from its globals as players left.
    ///
    /// A leave only shows in the globals until the entire map is shown again, so whenever this
    /// drops a player the caller has to save the result through [`Self::apply_players`] on the
    /// same frame.
    pub(super) fn selected_players(&self, engine_players: u8, entire_map: bool) -> u8 {
        match (entire_map, self.entire_map_players) {
            (true, Some(selected)) => selected & engine_players,
            _ => engine_players,
        }
    }

    /// Saves the selected visions while returning the mask SC:R needs for the current view.
    pub(super) fn apply_players(&mut self, selected: u8, entire_map: bool) -> u8 {
        if entire_map {
            self.entire_map_players = Some(selected);
            0xff
        } else {
            self.entire_map_players = None;
            selected
        }
    }

    /// A seek is starting the replay over.
    fn note_restart(&mut self) {
        self.restore_after_restart = true;
    }

    /// The visions a replay that started over has to show, once, given the ones SC:R reset it to.
    fn take_restore(&mut self, reset: u8) -> Option<u8> {
        std::mem::take(&mut self.restore_after_restart).then(|| self.shown_of(reset))
    }

    /// The visions to show out of `available`, the ones SC:R would show without the viewer.
    fn shown_of(&self, available: u8) -> u8 {
        available & !self.off
    }

    /// A perspective's vision is shown in place of the choice, which had the entire map shown or
    /// not as it took over.
    fn begin_perspective(&mut self, entire_map: bool) {
        self.under_perspective.get_or_insert(entire_map);
    }

    /// The perspective's vision stops being shown. Returns the entire-map setting and the visions
    /// out of `available` to show in its place, or `None` when no perspective's was shown.
    fn end_perspective(&mut self, available: u8) -> Option<(bool, u8)> {
        let entire_map = self.under_perspective.take()?;
        Some((
            self.show_entire_map.unwrap_or(entire_map),
            self.shown_of(available),
        ))
    }

    /// The viewer changed the vision by hand under a perspective, to `shown` with the entire map
    /// shown or not. That becomes their choice, in place of the one kept underneath.
    fn keep_perspective_vision(&mut self, shown: u8, entire_map: bool) {
        if self.under_perspective.take().is_some() {
            self.off = !shown;
            self.show_entire_map = Some(entire_map);
        }
    }
}

/// The players in a replay that SC:R gives vision to when it is started over, a bit per player,
/// less the ones that have left, given each player's slot type.
fn players_not_left(player_types: impl IntoIterator<Item = u8>) -> u8 {
    player_types
        .into_iter()
        .take(8)
        .enumerate()
        .filter(|&(_, player_type)| LEFT_PLAYER_TYPES.contains(&player_type))
        .fold(0xff, |players, (player, _)| players & !(1 << player))
}

impl BwScr {
    /// Notes the viewer changing the replay visions from `shown` to `chosen`, before they're
    /// written.
    pub fn note_replay_vision_choice(&self, shown: u8, chosen: u8) {
        self.replay_vision_choice.lock().note_change(shown, chosen);
    }

    /// Tells the vision choice a live seek is starting the replay over, which SC:R does for every
    /// seek back that keyframe seeking leaves to it.
    pub fn note_replay_vision_restart(&self) {
        self.replay_vision_choice.lock().note_restart();
    }

    /// Gives a replay that started over for a seek the visions the viewer chose, which SC:R turned
    /// back on. Call on the restarted game's first logic step, before it plays or fast-forwards
    /// anywhere: the remembered buildings the fast-forward leaves are then those visions' own.
    pub unsafe fn restore_replay_visions(&self) {
        unsafe {
            let reset = self.replay_visions.resolve();
            let mut choice = self.replay_vision_choice.lock();
            let Some(players) = choice.take_restore(reset) else {
                return;
            };
            let show_entire_map = choice.show_entire_map;
            drop(choice);
            if let Some(show) = show_entire_map {
                self.replay_show_entire_map.write(u8::from(show));
            }
            debug!(
                "Replay started over with visions {reset:#04x}, giving back the chosen {players:#04x}"
            );
            self.write_replay_visions(players);
        }
    }

    /// The players who haven't left the game, a bit per player.
    unsafe fn players_not_left(&self) -> u8 {
        unsafe {
            let players = self.players();
            players_not_left((0..8).map(|i| (*players.add(i)).player_type))
        }
    }

    /// Shows a replay the way the shown perspective asks: through its player's vision for as long
    /// as they are in the game, and through the viewer's choice again once that ends. Call every
    /// drawn frame, after the frame's own vision changes are written.
    ///
    /// Nothing here is noted as a choice of the viewer's, so the choice a seek gives back in the
    /// meantime is still theirs, and the perspective's vision replaces it again on the next frame.
    pub unsafe fn apply_perspective_vision(&self, wanted: PerspectiveVision) {
        unsafe {
            let entire_map_now = self.replay_show_entire_map.resolve() != 0;
            let not_left = self.players_not_left();
            let mut choice = self.replay_vision_choice.lock();
            let shown_now = choice.selected_players(self.replay_visions.resolve(), entire_map_now);
            let player = match wanted {
                PerspectiveVision::Player { player_id, sharing } => {
                    let own = 1u8 << (player_id & 7);
                    (not_left & own != 0).then_some(own | sharing)
                }
                PerspectiveVision::ViewersOwn => {
                    choice.keep_perspective_vision(shown_now, entire_map_now);
                    return;
                }
                PerspectiveVision::Off => None,
            };
            let (entire_map, players) = match player {
                Some(players) => {
                    choice.begin_perspective(entire_map_now);
                    (false, players & not_left)
                }
                None => match choice.end_perspective(not_left) {
                    Some(choice) => choice,
                    None => return,
                },
            };
            drop(choice);
            if entire_map == entire_map_now && players == shown_now {
                return;
            }
            self.replay_show_entire_map.write(u8::from(entire_map));
            self.write_replay_visions(players);
            game_thread::add_fow_sprites_for_replay_vision_change(self);
        }
    }

    /// Gives a replay restored to a keyframe the visions of the players who haven't left by the
    /// restored frame, less the ones the viewer turned off. Call right after the restore, with the
    /// restored player slots in place.
    pub unsafe fn restore_replay_visions_after_keyframe(&self) {
        unsafe {
            let not_left = self.players_not_left();
            let choice = self.replay_vision_choice.lock();
            let shown = choice.shown_of(not_left);
            if let Some(show) = choice.show_entire_map {
                self.replay_show_entire_map.write(u8::from(show));
            }
            drop(choice);
            if shown != self.replay_visions.resolve() {
                debug!("Keyframe restore shows visions {shown:#04x}");
            }
            self.write_replay_visions(shown);
            game_thread::add_fow_sprites_for_replay_vision_change(self);
        }
    }

    /// Shows the replay or observed game through the vision of `players`, a bit per player, draws
    /// the units that need detection as those players see them, and gives a replay the buildings
    /// those players would remember had their vision been shown since it began.
    ///
    /// SC:R's entire-map option sets both vision masks to all players. Keep the viewer's chosen
    /// player visions separately so they can be changed and restored when entire-map vision ends.
    ///
    /// Sets the minimap's tile vision along with the other two globals, as SC:R's own vision
    /// filter does. SC:R folds `minimap_tile_vision_mask ^ local_visions` into its turn sync
    /// hash, but only players send that hash and check it against others; replays and observers
    /// do neither, and they are the only ones that change visions.
    pub unsafe fn write_replay_visions(&self, players: u8) {
        unsafe {
            let entire_map = self.replay_show_entire_map.resolve() != 0;
            let effective = self
                .replay_vision_choice
                .lock()
                .apply_players(players, entire_map);
            self.replay_visions.write(effective);
            self.local_visions.write(effective);
            if let Some(mask) = &self.minimap_tile_vision_mask {
                mask.write(u32::from(effective) << 8);
            }
            self.redraw_units_needing_detection();
            crate::remembered_buildings::rebuild(self);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entire_map_keeps_player_choices_separate_from_the_effective_mask() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0x00);
        assert_eq!(choice.apply_players(0x00, true), 0xff);
        assert_eq!(choice.selected_players(0xff, true), 0x00);

        choice.note_change(0x00, 0x01);
        assert_eq!(choice.apply_players(0x01, true), 0xff);
        assert_eq!(choice.selected_players(0xff, true), 0x01);
        choice.note_change(0x01, 0x02);
        assert_eq!(choice.apply_players(0x02, true), 0xff);
        assert_eq!(choice.selected_players(0xff, true), 0x02);

        assert_eq!(choice.apply_players(0x02, false), 0x02);
        assert_eq!(choice.selected_players(0x02, false), 0x02);
        assert_eq!(choice.entire_map_players, None);
    }

    #[test]
    fn a_leave_during_entire_map_does_not_change_the_viewers_choices() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0x05);
        assert_eq!(choice.apply_players(0x05, true), 0xff);

        // SC:R removes player 2 as they leave. Reapplying entire-map vision must not record the
        // removal as the viewer turning that vision off.
        let selected = choice.selected_players(0xfb, true);
        assert_eq!(selected, 0x01);
        assert_eq!(choice.apply_players(selected, true), 0xff);
        assert_eq!(choice.shown_of(0xfb), 0x01);

        choice.note_restart();
        let before_leave = choice.take_restore(0xff).unwrap();
        assert_eq!(before_leave, 0x05);
        assert_eq!(choice.apply_players(before_leave, true), 0xff);
        assert_eq!(choice.selected_players(0xff, true), 0x05);

        let after_leave = choice.shown_of(0xfb);
        assert_eq!(after_leave, 0x01);
        assert_eq!(choice.apply_players(after_leave, true), 0xff);
        assert_eq!(choice.apply_players(after_leave, false), 0x01);
    }

    #[test]
    fn a_perspective_leaves_the_viewers_choice_underneath() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0xfb);
        choice.begin_perspective(false);
        // Later frames of the same perspective don't replace what was kept.
        choice.begin_perspective(true);
        // A seek in the meantime gives back the choice, not the perspective's vision.
        assert_eq!(choice.shown_of(0xff), 0xfb);
        // Player 1 left while the perspective was shown.
        assert_eq!(choice.end_perspective(0xfd), Some((false, 0xf9)));
        assert_eq!(choice.end_perspective(0xfd), None);
    }

    #[test]
    fn a_guess_undone_under_a_perspective_is_undone_in_the_choice() {
        let mut choice = ReplayVisionChoice::new();
        // Player 0 starts without units and is guessed to only watch.
        choice.note_change(0xff, 0xfe);
        choice.note_guess(0x01, 0);
        // Their perspective shows their vision, which is on screen as they get units.
        choice.begin_perspective(false);
        choice.note_guess(0, 0x01);
        assert_eq!(choice.end_perspective(0xff), Some((false, 0xff)));
    }

    #[test]
    fn a_perspective_gives_back_the_entire_map_the_viewer_chose() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_entire_map_change(true);
        choice.begin_perspective(true);
        assert_eq!(choice.end_perspective(0xff), Some((true, 0xff)));

        // Without a choice of the viewer's, the setting is as the perspective found it.
        let mut choice = ReplayVisionChoice::new();
        choice.begin_perspective(true);
        assert_eq!(choice.end_perspective(0xff), Some((true, 0xff)));
    }

    #[test]
    fn a_vision_changed_under_a_perspective_becomes_the_choice() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0xfb);
        choice.begin_perspective(true);
        choice.keep_perspective_vision(0x03, false);
        assert_eq!(choice.shown_of(0xff), 0x03);
        assert_eq!(choice.show_entire_map, Some(false));
        assert_eq!(choice.end_perspective(0xff), None);

        // With no perspective's vision shown there is nothing to keep.
        choice.keep_perspective_vision(0x30, true);
        assert_eq!(choice.shown_of(0xff), 0x03);
    }

    #[test]
    fn initial_entire_map_uses_native_players_until_a_choice_is_saved() {
        let mut choice = ReplayVisionChoice::new();
        assert_eq!(choice.selected_players(0xf5, true), 0xf5);
        assert_eq!(choice.entire_map_players, None);
        assert_eq!(choice.apply_players(0xf5, true), 0xff);
        assert_eq!(choice.selected_players(0xff, true), 0xf5);
    }

    #[test]
    fn a_restart_gets_every_vision_but_the_ones_turned_off_once() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0xfe);
        assert_eq!(
            choice.take_restore(0xff),
            None,
            "nothing to give back without a restart"
        );
        choice.note_restart();
        assert_eq!(choice.take_restore(0xff), Some(0xfe));
        assert_eq!(choice.take_restore(0xff), None, "given back once");
    }

    #[test]
    fn a_vision_turned_back_on_is_not_turned_off_by_a_restart() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0xfc);
        choice.note_change(0xfc, 0xfd);
        choice.note_restart();
        assert_eq!(choice.take_restore(0xff), Some(0xfd));
    }

    #[test]
    fn a_vision_sc_r_took_away_for_a_leave_comes_back() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0xfe);
        // The other player leaves, and SC:R takes their vision away (0xfe to 0xfc) on its own.
        choice.note_restart();
        assert_eq!(choice.take_restore(0xff), Some(0xfe));
    }

    #[test]
    fn players_who_left_have_no_vision_to_give_back() {
        assert_eq!(players_not_left([2, 2, 0, 0, 0, 0, 0, 0]), 0xff);
        assert_eq!(players_not_left([2, 10, 0, 0, 0, 0, 0, 0]), 0xfd);
        assert_eq!(players_not_left([11, 2, 1, 10, 0, 0, 0, 0]), 0xf6);
        assert_eq!(
            players_not_left([2; 12].into_iter().chain([10])),
            0xff,
            "only the eight player slots have replay vision"
        );
    }

    #[test]
    fn a_keyframe_restore_shows_the_players_still_in_less_the_ones_turned_off() {
        let mut choice = ReplayVisionChoice::new();
        choice.note_change(0xff, 0xfe);
        assert_eq!(choice.shown_of(0xff), 0xfe);
        assert_eq!(choice.shown_of(0xfd), 0xfc);
        // Restoring doesn't stand in for the restart's own giving back.
        choice.note_restart();
        assert_eq!(choice.shown_of(0xff), 0xfe);
        assert_eq!(choice.take_restore(0xff), Some(0xfe));
    }

    #[test]
    fn a_vision_turned_on_after_sc_r_took_it_away_stays_on() {
        let mut choice = ReplayVisionChoice::new();
        // SC:R took the second player's vision away (0xff to 0xfd) as they left, and the viewer
        // turns it back on.
        choice.note_change(0xfd, 0xff);
        choice.note_restart();
        assert_eq!(choice.take_restore(0xff), Some(0xff));
    }
}
