---
name: sandbox-roundtrip
description: Check that a saved sandbox position still comes back exactly - open committed fixture scenarios (every unit state, all three races) in a dev app instance's game, check every state settles, save, reopen and re-save and compare the scenarios, test from the edited position and back with equal state hashes, and play and retry a drill rep from the same hash, on the 64-bit or 32-bit game. Run it before and after changing the sandbox (game/src/bw_scr/sandbox), the scenario format (common/sandbox/scenario.ts, game/src/sandbox_scenario.rs) or the app's scenario handling.
---

# Sandbox round trip

```bash
node .claude/skills/sandbox-roundtrip/roundtrip.mjs [--instance N] [--x86] [--keep] [--only terran,zerg,protoss,drill,zgoals,tgoals,nodrill]
```

Unattended, a few minutes. It needs the dev stack up (**dev-env** skill), a debug game DLL built
from this checkout (`game\build.bat`, plus `game\build.bat x86` for `--x86`) and, after a change to
`app/` or `common/`, `pnpm run build-app-main`. It runs in instance 2 unless told otherwise, never
in instance 1, launching (and logging in) the instance through **verify-app**'s `sb-app.mjs` if it
isn't up, and stopping it again at the end if it launched it. `--x86` sets `launch32Bit` in the
instance's `settings-sessionN.json`, restarting the instance if it runs with the other setting, and
puts the setting back on every exit path. Its scenario files are written to the shared
`%APPDATA%\ShieldBattery-Local\scenarios` under fresh ids, named `zz round trip …`, and deleted at
the end, like its games; `--keep` leaves the files, the last game and the instance for debugging.
Exit code 0 only if every check passed.

The game is driven only through debug-build controls: `window.__sbDebugGame.queryGameState` (whose
`sandbox` field reports the mode, the frame, the settle's report and the state each position was
kept and put back with, each drill rep's start and end state with its goals, and each save's
outcome) and the `activeGameDebugSandbox` IPC (save, Test, Edit, start and retry a drill rep, remove
a goal of the drill being made, queued exactly as the overlay's controls queue them; and `command`,
which sends a selection of the person's units of a type and a game command through the game's
command sender, as their input does). Scenarios are started with the client's own `startSandboxGame`
action. No clicks on the overlay, so redesigning it doesn't break this.

## The checks

Each case prints one `PASS`/`FAIL` line per check, with a diff on failure.

| Check | Passes when |
| --- | --- |
| `1 opens` | The fixture's game starts, its units are rebuilt and settled, and it is in Edit. |
| `2 settle` | The DLL's settle report has every state reached and none given up. |
| `3a saved = fixture` | Saving straight away gives back the fixture (see comparing, below). |
| `4 edit/test/edit hash` | Test runs 300 frames from the edited position; going back to Edit puts back the position kept at the same frame with the same state hash. |
| `3b reopened settles` | The saved file opens and settles again. |
| `3c re-saved = saved` | Saving the reopened game gives back the first save. |
| `5a opens in Play` | The drill sample (`common/sandbox/scenario-drill-sample.json`, a copy) opens in Play. |
| `5b rep starts` | Starting the drill starts rep 1. |
| `5c retry hash` | Retrying starts rep 2 at the frame and state hash rep 1 started from. |
| `7a opens in Play` | `zgoals`/`tgoals`: the Zerg or Terran fixture, with a drill of no Kill goal (lose none, of any type and of the types that change during the rep) and a 14 second time limit, opens in Play. |
| `7b passes at time limit` | Rep 1 passes at its time limit with nothing lost, while a worker gathers gas, eggs, a Cocoon and a Lurker Egg hatch (`zgoals`) and a Siege Tank unsieges (`tgoals`). |
| `7c card order left out` | `zgoals`: a Stop given on the start card doesn't reach rep 1, which ends after as many frames and with the same state hash as its retry. |
| `8a saved without drill` | `nodrill`: the drill sample opened in Edit with every goal removed saves over its file with no drill. |
| `8b reopens` | That file opens again. |
| `6 log hygiene` | The game log written during the run has no `Long frame`, `OnIllegalNetRandCall`, `panicked` or `Could not find` line, and there is no new BlizzardError dump or `latest_crash.dmp`. |

Comparing two scenarios: units are matched by owner and type, nearest first, so indexes may differ;
a unit may stand up to 4 map pixels (x and y distances summed) from where it was; every other field
(hit points, shields, energy, the order, every state) must be equal, the indexes a unit names others
by (`loadedIn`, `attachedTo`, `builder`, `rally.unit`, an attack order's target) compared through
the matching. Players, resources, cheats, camera, map, game type and drill must be equal, and the
creep equal tile for tile.

## Reading a failure

- A diff line reads `unit #12 Siege Tank (sieged) [type 30, owner 0] at (2700, 3300): 'hangar' 4 -> 3`:
  the unit by its index in the first scenario, then the field, before and after. `missing` and
  `extra` are units with no match; a unit that changed type shows as one of each.
- `3a` failing alone means the rebuild or the settle doesn't make the fixture's units what it says
  (or the capture reads them back differently); `3c` failing too means it isn't even stable from
  the game's own save. Look at the game log's `Sandbox scenario:` lines for the rebuild and settle.
- `2 settle` lists each state given up on as the scenario unit's index, the goal and why.
- `4` failing means the edited position kept on entering Test is not what comes back on leaving it:
  some state the snapshot misses. The rollback skill's snapshot-range notes apply.
- `5c` failing means a retry doesn't start where rep 1 did.
- `7b` lists each goal's value, target and state at the rep's end; the game log's `Sandbox drill:`
  lines say which tracked unit changed type or went, and why it counted as lost or not.
- A `run`/`setup` failure is the harness itself (no instance, no debug DLL, no map): the message
  says which. The map is found by the scenario's hash among the listed maps; upload The Gardens if
  the dev database lacks it.
- Re-run one case with `--only <name> --keep` and look at the game it leaves.

## The fixtures

`common/sandbox/round-trip-fixtures/`, on The Gardens, each with a `description` saying what it
holds. `common/sandbox/round-trip-fixtures.test.ts` reads each back with `readSandboxScenario`,
checks that between them every unit state field, every order kind and the variants below are
covered (a new format field stops it compiling until a fixture holds it), and
`game/src/sandbox_scenario.rs` reads them on the DLL's side.

| Fixture | You / computer | Holds |
| --- | --- | --- |
| `terran.json` | Terran / Zerg | training queue, rally to a unit and to a point, Nuclear Silo with a nuke, an addon being built, a building an SCV builds (one carrying minerals), carrying minerals and gas, loaded in a Dropship and a Bunker, sieged, Spider Mines, lifted, research (tech) and upgrade, research in a building with an addon and in an addon, stim, cloaked Ghost and Wraith, parasited, blinded, kills, hold, patrol and move orders |
| `zerg.json` | Zerg / Terran | Larvae, a Hatchery morphing to a Lair, Egg, Cocoon and Lurker Egg, a building being made, upgrade and research, burrowed Zergling, Lurker and Drone carrying minerals, loaded in an Overlord, carrying gas, gather and attack-unit and attack-move orders, parasited, kills, rally to a point, creep, and creep no building spreads |
| `protoss.json` | Protoss / Terran | training queues, rally to a point and a unit, upgrade and research powered by a Pylon, loaded in a Shuttle (a Probe carrying minerals among them), a Reaver's and a Carrier's hangars, carrying minerals and gas, parasited, blinded, kills, hold |

What the format can hold that the fixtures leave out, and why, is listed in the module doc of
`game/src/bw_scr/sandbox/scenario/capture.rs` and below:

- A Nuclear Silo training its nuke (`training: { queue: [14] }`) and a Silo holding one can't share
  a fixture's single Command Center; the held nuke is covered, the one in training only by unit tests.

A unit is made at rest where it was saved, so one placed by hand where the game wouldn't leave an
idle unit (its box over a cliff edge, or overlapping another unit) stays there through the settle;
the Marine at (2900,3150) and the Reaver at (3000,3200) stand on such spots.
