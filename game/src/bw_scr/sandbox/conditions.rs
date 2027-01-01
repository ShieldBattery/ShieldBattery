//! The conditions a sandbox game starts with, as its setup asks: the minerals and gas the local
//! player has, and the cheats that are on from the first frame.
//!
//! They are applied at the first logic step, before the state the game started from is taken, so
//! that putting the start back puts back the resources with it. The cheats are turned on the way
//! the sandbox controls turn them on, so the controls show them as on and the player can turn
//! them off again like any other. Whichever are on stay on as the game goes back to its setup.

use std::sync::atomic::{AtomicBool, Ordering};

use overlay_ui::sandbox::Cheat;

use super::cheat_flag;
use crate::app_messages::{CarriedOver, SandboxOptions};
use crate::game_thread;

/// Whether this game's starting conditions have been applied.
static APPLIED: AtomicBool = AtomicBool::new(false);

/// What a sandbox game starts with.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StartingConditions {
    /// The minerals and gas the local player starts with, or `None` for the game's usual amounts.
    pub resources: Option<u32>,
    pub cheats: CheatSetting,
}

/// Which cheats are on.
#[derive(Copy, Clone, Debug, Default, Eq, PartialEq)]
pub struct CheatSetting {
    /// The cheat flags wanted on (see [`cheat_flag`]).
    pub flags: u32,
    /// Whether the map is revealed.
    pub reveal_map: bool,
}

impl CheatSetting {
    pub fn with(mut self, cheat: Cheat) -> CheatSetting {
        match cheat_flag(cheat) {
            Some(bit) => self.flags |= bit,
            None => self.reveal_map = true,
        }
        self
    }
}

impl StartingConditions {
    /// The conditions `options` ask for, with the cheat names among them that this build doesn't
    /// know.
    pub fn of(options: &SandboxOptions) -> (StartingConditions, Vec<&str>) {
        let mut unknown = Vec::new();
        let cheats = options
            .cheats
            .iter()
            .fold(CheatSetting::default(), |cheats, name| {
                match cheat_named(name) {
                    Some(cheat) => cheats.with(cheat),
                    None => {
                        unknown.push(name.as_str());
                        cheats
                    }
                }
            });
        let conditions = StartingConditions {
            resources: options.resources,
            cheats,
        };
        (conditions, unknown)
    }
}

/// The cheat a sandbox game's setup names `name`.
pub fn cheat_named(name: &str) -> Option<Cheat> {
    Some(match name {
        "revealMap" => Cheat::RevealMap,
        "invincible" => Cheat::Invincible,
        "fastBuild" => Cheat::FastBuild,
        "noSupplyLimit" => Cheat::NoSupplyLimit,
        "noTechRequirements" => Cheat::NoTechRequirements,
        "unlimitedEnergy" => Cheat::UnlimitedEnergy,
        _ => return None,
    })
}

/// What a sandbox game's setup names `cheat`.
fn cheat_name(cheat: Cheat) -> &'static str {
    match cheat {
        Cheat::RevealMap => "revealMap",
        Cheat::Invincible => "invincible",
        Cheat::FastBuild => "fastBuild",
        Cheat::NoSupplyLimit => "noSupplyLimit",
        Cheat::NoTechRequirements => "noTechRequirements",
        Cheat::UnlimitedEnergy => "unlimitedEnergy",
    }
}

/// The names of the cheats that are on with the cheat flags `flags` wanted and the map revealed or
/// not, as a setup that starts a game with them names them.
pub(super) fn cheats_on(flags: u32, reveal_map: bool) -> Vec<&'static str> {
    Cheat::ALL
        .into_iter()
        .filter(|&cheat| cheat_flag(cheat).map_or(reveal_map, |bit| flags & bit != 0))
        .map(cheat_name)
        .collect()
}

/// The conditions this game's setup asks for, warning of each cheat named that this build doesn't
/// know when `warn_unknown` is set.
fn of_this_game(warn_unknown: bool) -> StartingConditions {
    let Some(setup) = game_thread::setup_info() else {
        return StartingConditions::default();
    };
    let (conditions, unknown) = StartingConditions::of(&setup.sandbox_options);
    if warn_unknown {
        for name in unknown {
            warn!("Sandbox: the setup names a cheat this build doesn't know, {name:?}; skipped");
        }
    }
    conditions
}

/// What this game goes on from, if it takes the place of another.
pub(super) fn carried_over() -> Option<&'static CarriedOver> {
    game_thread::setup_info()?
        .sandbox_options
        .carried_over
        .as_ref()
}

/// The cheats that were on as the game started.
pub(super) fn starting_cheats() -> CheatSetting {
    of_this_game(false).cheats
}

/// The cheats the controls are to show as on before the conditions are applied: none once they
/// have been.
pub(super) fn cheats_pending() -> CheatSetting {
    match APPLIED.load(Ordering::Relaxed) {
        true => CheatSetting::default(),
        false => starting_cheats(),
    }
}

/// Takes this game's starting conditions as being due again, for a new game.
pub(super) fn reset_for_game_init() {
    APPLIED.store(false, Ordering::Relaxed);
}

/// The starting conditions to apply, the first time this is called in a game with a local player
/// to apply them to, and `None` after that.
pub(super) fn take_due(has_local_player: bool) -> Option<StartingConditions> {
    if !has_local_player || APPLIED.swap(true, Ordering::Relaxed) {
        return None;
    }
    Some(of_this_game(true))
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn every_cheat_has_the_name_the_setup_gives_it() {
        let names = [
            ("revealMap", Cheat::RevealMap),
            ("invincible", Cheat::Invincible),
            ("fastBuild", Cheat::FastBuild),
            ("noSupplyLimit", Cheat::NoSupplyLimit),
            ("noTechRequirements", Cheat::NoTechRequirements),
            ("unlimitedEnergy", Cheat::UnlimitedEnergy),
        ];
        for (name, cheat) in names {
            assert_eq!(cheat_named(name), Some(cheat), "{name}");
            assert_eq!(cheat_name(cheat), name);
        }
        assert_eq!(names.len(), Cheat::ALL.len());
        assert_eq!(cheat_named("RevealMap"), None);
        assert_eq!(cheat_named(""), None);
    }

    #[test]
    fn the_conditions_are_what_the_options_ask_for() {
        let options = SandboxOptions {
            start_locations: Vec::new(),
            resources: Some(5000),
            cheats: vec![
                "revealMap".into(),
                "fastBuild".into(),
                "showMeTheMoney".into(),
                "noSupplyLimit".into(),
            ],
            ..SandboxOptions::default()
        };
        let (conditions, unknown) = StartingConditions::of(&options);
        assert_eq!(unknown, ["showMeTheMoney"]);
        assert_eq!(conditions.resources, Some(5000));
        assert!(conditions.cheats.reveal_map);
        assert_eq!(
            conditions.cheats.flags,
            cheat_flag(Cheat::FastBuild).unwrap() | cheat_flag(Cheat::NoSupplyLimit).unwrap()
        );
    }

    #[test]
    fn the_cheats_that_are_on_start_another_game_with_them() {
        let on = CheatSetting::default()
            .with(Cheat::RevealMap)
            .with(Cheat::NoSupplyLimit);
        let names = cheats_on(on.flags, on.reveal_map);
        assert_eq!(names, ["revealMap", "noSupplyLimit"]);
        let options = SandboxOptions {
            cheats: names.into_iter().map(Into::into).collect(),
            ..SandboxOptions::default()
        };
        assert_eq!(StartingConditions::of(&options).0.cheats, on);
        assert!(cheats_on(0, false).is_empty());
    }

    #[test]
    fn no_options_leave_the_game_as_it_starts() {
        let options = SandboxOptions::default();
        let (conditions, unknown) = StartingConditions::of(&options);
        assert!(unknown.is_empty());
        assert_eq!(conditions, StartingConditions::default());
        assert_eq!(conditions.cheats.flags, 0);
        assert!(!conditions.cheats.reveal_map);
    }
}
