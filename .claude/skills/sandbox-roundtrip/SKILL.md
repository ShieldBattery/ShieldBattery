---
name: sandbox-roundtrip
description: Check that a saved sandbox position still comes back exactly and that a scenario plays back the same every time - open committed fixture scenarios (every unit state, all three races) in a dev app instance's game, check every state settles, save, reopen and re-save and compare the scenarios, run from the setup and back with equal state hashes, restart running and paused and start from a moment reached, watch a scenario's reference run to the same state hash twice and in another launch, try, rewind, seek and review attempts to the hashes they had, record a reference run in the builder and play it back from the saved file, add a moment while looking over the run in the builder, try past research finishing again after watching it finish, record a computer side's orders and play them back the same in the builder and in another launch, with their fallbacks, play a computer side by simple rules the same every time with each reaction happening, place a passing attempt on the same level every time and keep its best, open a format 1 scenario, and practice a moment cut from a replay straight in Try (the same every time, rewound to the moment, the other side held still, saved, played as the other side, and a replay side that drifts handing over on the same frame every time), on the 64-bit or 32-bit game. Run it before and after changing the sandbox (game/src/bw_scr/sandbox), the scenario format (common/sandbox/scenario.ts, game/src/sandbox_scenario.rs) or the app's scenario handling.
---

# Sandbox round trip

```bash
node .claude/skills/sandbox-roundtrip/roundtrip.mjs [--instance N] [--x86] [--keep] [--only terran,zerg,protoss,drift,clock,walls,play,record,editrecord,preview,finish,long,gas,untouched,v1,zgoals,tgoals,nogoals,layered,fallback,rules,levels,cut,handover]
```

Unattended, a few minutes. It needs the dev stack up (**dev-env** skill), a debug game DLL built
from this checkout (`game\build.bat`, plus `game\build.bat x86` for `--x86`) and, after a change to
`app/` or `common/`, `pnpm run build-app-main`. It runs in instance 2 unless told otherwise, never
in instance 1, launching (and logging in) the instance through **verify-app**'s `sb-app.mjs` if it
isn't up, and stopping it again at the end if it launched it. `--x86` sets `launch32Bit` in the
instance's `settings-sessionN.json`, restarting the instance if it runs with the other setting, and
puts the setting back on every exit path. Its scenario files are written to the shared
`%APPDATA%\ShieldBattery-Local\scenarios` under fresh ids, named `zz round trip …`, and deleted at
the end, like its games, also from the instance's account on the server, which the app's sync
uploads them to; `--keep` leaves the files, the last game and the instance for debugging. Another
instance logged in to a different account that syncs while a case runs can claim a case's file
before the case saves it, and the save is then refused: run nothing else that saves scenarios or
plays them meanwhile.
Exit code 0 only if every check passed.

The game is driven only through debug-build controls: `window.__sbDebugGame.queryGameState` (whose
`sandbox` field reports the mode, the clock, whether it is paused, the frame, the settle's report, the state each position was kept
and put back with, each run's notes (`runs`: a reference run's or attempt's start, end, seek,
rewind, try-from-here, and a recording's start and end, each with the frame of the run and its
state hash), every attempt kept with its outcome, events and commands, the session's goals,
moments and frame, the reference run's state hash at each of its frames, and each save's outcome)
and the `activeGameDebugSandbox` IPC (save, back to the setup, restart, start from here, record, watch, try, continue, rewind, stop,
seek, flip, try from here, pause, speed, acting as another player, erasing in a box and the
scenario changes, queued exactly as the overlay's controls queue them; and `command`, which sends a
selection of the units of a type of the player the person acts as and a game command through the
game's command sender, as their input does). A run that played back recorded sides notes what the
playback did (`playback`: commands played and dropped, units found by place, orders at units gone
made attack-moves, units sent on again and sent on after their recording ended). Scenarios are started with
the client's own `startSandboxGame` action, on their setup or to be played. No clicks on the overlay, so
redesigning it doesn't break this.

## The checks

Each case prints one `PASS`/`FAIL` line per check, with a diff on failure.

| Check | Passes when |
| --- | --- |
| `1 opens` | The fixture's game starts, its units are rebuilt and settled, and it stands on its setup. |
| `2 settle` | The DLL's settle report has every state reached and none given up. |
| `3a saved = fixture` | Saving straight away gives back the fixture (see comparing, below), and the name given the copy, which holds Cyrillic, Hangul, Hanzi and an emoji. |
| `4 setup/run/setup hash` | The game runs 300 frames from the setup; going back to it puts back the position kept at the same frame with the same state hash. |
| `3b reopened settles` | The saved file opens and settles again. |
| `3c re-saved = saved` | Saving the reopened game gives back the first save, its name too. |
| `24a opens paused at 0:00` | `clock`: a Terran base with six Zerglings for the computer (`lingDefense`) opens paused with its clock at 0:00, and stays on the same frame. |
| `24b restart while running runs on from 0:00` | Restarted at 120 frames or so, the setup comes back with the state hash it was kept with, and the game runs on from it. |
| `24c changes made paused after 0:00 are of that moment` | A Marine placed and an upgrade given while paused partway leave the game held on its frame, and are noted as changes going back would drop. |
| `24d the start saved after 0:00 is the setup` | Saving the start from there saves what the setup did, and leaves the game where it was, its changes with it. |
| `24e restart while paused lands paused at 0:00 without the changes` | The setup comes back with its hash, paused at 0:00, and saves as it did at first. |
| `24f the other side's units take orders as the game runs` | A move given as the Zerg side, not recording, is taken while the game runs. |
| `24g starting from here makes the moment the setup` | The game stands paused at 0:00 on the frame it had reached, and the save holds the Marine placed and the Zerglings where the order took them. |
| `25a says what each wall lets through` | `walls`: on open ground, a ring of Armories, one of Supply Depots and one of Engineering Bays, with a Zergling, a Zealot and a Dragoon in each. The check of walls says none of the three gets out of the first, the Zergling alone out of the second and all of them out of the third. |
| `25b the units that get out are those` | Each unit is sent straight at a gap, and after 200 frames the ones outside their ring are exactly the ones the check named. |
| `25c follows the buildings` | A corner of the Armories killed, the check finds the gap between the two beside it, which lets nothing by, and going back to the setup brings back the gaps as they were. |
| `9a opens` | `play`: the muta sample (`common/sandbox/scenario-muta-sample.json`, a copy with a moment added on frame 0) opens to be played, its reference run followed to its end as it opens, from the start hash it was recorded from. |
| `9b watch = followed` | Watching the reference run at 8x ends on the state hash it was followed to, and notes a state hash for each of its frames. |
| `9c watch again` | Watching it again ends on the same hash. |
| `9j watch holds on moments` | Watching holds on the frame-0 moment without running a frame, holds again when sought to a later moment's frame, and not when sought between moments. |
| `9k hints change in the attempt` | In an attempt, hints turned off hide every moment's hint at once and turned back to fading show them again. |
| `9d try and stop` | An attempt with four commands, stopped at frame 150 or so, is kept with its commands, its end frame and `stopped`. |
| `9e review seeks to the end` | Reviewing it, a seek to frame 0 and then to its end frame lands on the hash it ended on. |
| `9f review plays to the end` | Played back from frame 0 at 8x, the review reaches the hash it ended on. |
| `9g flip = reference at N` | Turned to the reference run at a frame between keyframes (141, past where `9j` left watching), the reference run's hash is the one watching it had at that frame, and its goals are the ones the attempt was compared with there. |
| `9h rewind = keyframe` | A rewind of an attempt run 200 frames lands on a keyframe at least 120 frames back, with the keyframe's hash. |
| `9i second launch` | Opened again, the reference run starts and ends on the same hashes, and an attempt starts on the same hash. |
| `10a records` | `record`: the muta sample with no reference run opens on its setup, and Record keeps three commands over about 220 frames. |
| `10b saves it` | The saved file holds the run: its frames, its commands and the start hash. |
| `10c watched from the builder` | Watching it from the builder ends on the hash the recording ended on. |
| `10d played back in another launch` | The saved file opened to be played starts on the recording's start hash and follows the run to its end hash. |
| `12a records from a changed setup` | `editrecord`: the muta sample with no reference run opens on its setup, three Mutalisks are added, and Record rebuilds the setup in the game before recording from it. |
| `12b saves it` | The saved file holds the added Mutalisks and the run, with its start hash and where the view was. |
| `12c played back in another launch` | The saved file opened to be played starts on the rebuilt position's hash and follows the run to the recording's end hash. |
| `13a moments edited over the run` | `preview`: the muta sample opened on its setup has its reference run looked over from the builder (paused at the run's start); a moment added at frame 150 after a seek there comes into the run, gets a caption (in several scripts, with an emoji) and a path, and going back puts back the setup kept at the same frame with the same state hash. |
| `13b saves the moment` | The saved file holds the sample's moments and the new one, with its caption and path, and the reference run unchanged. |
| `14a watched to its end` | `finish`: the Terran fixture, with a reference run of no commands lasting a second past the first of its research and upgrades finishing, opens to be played and is watched to its end. |
| `14b tried past it` | An attempt then runs past that frame: the research finishes again in it, which the game's observer UI, whose records the sandbox doesn't put back, has seen finish before. |
| `16a followed as it opens` | `long`: the Terran fixture, with a reference run of no commands lasting 2880 frames, opens to be played: its reference run is followed to its end over many calls of the game loop, ending on the state hash the harness has for it (`LONG_END_HASH`, the same on both games), and the game logs no `Long frame`. |
| `16b tried and watched meanwhile` | Opened again, an attempt asked for at once starts before the reference run is followed through, from the same start hash; stopped and reviewed, the follow-through finishes in Review on the same hash, Watch asked meanwhile starts after it, and watching ends on that hash too, with no `Long frame` logged. |
| `15 gas buildings take their geysers` | `gas`: the Terran fixture opened on its setup, a Refinery made on a free geyser and the position saved: the save lists the place of each completed gas building, the one the rebuild made and the new one, once, with no geyser left under it. |
| `22a an edit saves the units it left untouched as read` | `untouched`: the drift fixture (with explored tiles added to its players) opened on its setup, its Firebat ordered, its last unit erased and a Marine placed, then the game run and gone back: the save lists every other unit exactly as the fixture does, index included, though the rebuild pushed the stacked air units apart and a capture reads them elsewhere; the Firebat with its new order, the Marine last, and each player's explored tiles as they were. |
| `22b another edit and save leaves them as read` | The save opened again, another Marine placed and saved: the untouched units and the first Marine are saved as before. |
| `22c a patrol moved on keeps its way back` | The drift fixture opened on its setup, the game run 16 frames or so and started from there: the Marine and the Wraith partway along their patrols are saved farther along, with the same patrol and way back as the fixture. |
| `11 v1 converts and opens` | `v1`: `common/sandbox/scenario-v1-sample.json`, of format 1, opens to be played with its goals. |
| `7a opens to play` | `zgoals`/`tgoals`: the Zerg or Terran fixture, with a pass goal to last 333 frames and fail goals to lose none (of any type, and of the types that change during the attempt), opens to be played. |
| `7b passes once it lasted` | Attempt 1 passes at frame 333 with nothing lost, while a worker gathers gas, eggs, a Cocoon and a Lurker Egg hatch (`zgoals`) and a Siege Tank unsieges (`tgoals`). |
| `7c start order left out` | `zgoals`: a Stop given on the start doesn't reach attempt 1, which ends on the same frame and hash as the next. |
| `17a the Zerg side recorded` | `layered`: `lingDefense` opened on its setup with no reference run: a take in which the author acts as the Zerg side and gives the Zerglings three orders ends as `recordedSides` with the author themselves again, and the save holds the Zerg side `recorded` with those commands, and no reference run. |
| `17b the person recorded against them` | With the side's recording to end hunting, a take of the person's Marines alone plays the Zerglings back, becomes the reference run and is saved with the commands of both players and an `opponentsHash`; the Zerg side's recording is saved unchanged. |
| `17c watched twice the same` | Watching the reference run from the builder twice ends both times on the hash the take ended on. |
| `17d tried twice the same` | Two attempts from the builder, the Zerglings played back in them, have the same hash at frame 300. |
| `17e the same in another launch` | The saved file opened to be played follows its reference run to the take's end hash with `referenceMatches`, and an attempt has the builder's hash at frame 300. |
| `18a an order at a unit gone attack-moves` | `fallback`: the Zerglings recorded to attack an SCV: in an attempt with the SCV there the order plays as recorded; with the mineral line erased on the setup, it is made an attack-move to where the SCV stood (`converted`). |
| `18b idle units sent on as the recording ends` | A recording of the Zerglings giving no orders, tried with each end: staying sends none on, hunting and an attack-move to the scenario's area send all six, and the three attempts end on different hashes at frame 120. |
| `18c the same in another launch` | Saved with the attack-move end and opened to be played, an attempt has the builder's hash at frame 120. |
| `19a tried twice the same` | `rules`: the Zerg rush played by simple rules (`rulesRush`): four Zerglings attack-move into the mineral line at frame 24, fighting back, retreating below 60% to where they started and starting over every 240 frames; two Zerglings and two Hydralisks hold their spot and chase within 5 tiles; the person's Marines attack-move to the mineral line and a Wraith flies past the spot. Two attempts in the builder have the same hash at frame 360 and the same `rules` note, which gave orders. |
| `19b rewound and tried on from here exactly` | An attempt run to frame 300 and rewound comes back on its keyframe's hash and has the first attempt's hash at frame 360; tried on from frame 200 of its review, the new attempt has it at frame 360 too. |
| `19c each reaction happens` | The first attempt's `rules` note counts units that fought back, retreated, chased, gave up and went back to their order; with the reactions turned off none happen and the hash at frame 360 differs. |
| `19d the repeat starts the orders over` | The Raiders' orders were given again in a second round (`repeats`). |
| `19e an order given on the setup is kept, not run` | With the Guards open and the order time at frame 120, a move given as the Zerg side to the Hydralisks is saved as the Guards' order at frame 120, and the Hydralisks are saved where they stood. |
| `19f a reference run recorded against the rules` | A take of the person's Marines ends as `recorded`, and the save holds a reference run with the person's and the rules' commands and an opponents hash, the Zerg side still following its rules. |
| `19g watched twice the same` | Watched twice from the builder, the reference run ends on the take's hash. |
| `19h the same in another launch` | The saved file opened to be played follows its reference run to the take's end hash with `referenceMatches`, and an attempt has the builder's hash at frame 360. |
| `20a the author's Try spaces the bars` | `levels`: two of the rush's Zerglings by the person's Marines (`lingsByMarines`), a pass goal to kill both. A Try in the builder passes, and with the headline number set to time taken the author's run is the Try's (`draftLevels`), on the Diamond bar; the Silver bar steps by a second, the run named Champion is on the Champion bar, and the save holds the levels with the run. |
| `20b a pass reaches the same level twice` | Opened to be played, no best is shown; an attempt passes on the Diamond bar at MMR 1880 and is a new best, and a second reaches the same level and isn't. |
| `20c the best is kept and shown on reopening` | The attempts file keeps one best, and in another launch the session shows it (`earlier` false) and an attempt reaches the same level. |
| `20d a changed challenge makes the best earlier` | With a fail goal's count changed in the file, the best is shown as of an earlier version, a pass is a new best and the attempts file keeps two. |
| `21a opens in Try, never saved` | `cut`: the Zerg rush of `layered` as a scenario practiced from a moment of a replay is (no goals, the Zerg side controlled by the replay, the replay's commands of both sides from the moment on) is launched as the replay viewer's Practice from here launches one: straight in Try, never saved. The first attempt starts at the moment, the session offers what a cut scenario switches between, and no file is written. |
| `21b tried twice the same` | The first attempt and Try again have the same hash 240 frames on, the Zerglings' commands played back; Try again starts on the first attempt's start hash. |
| `21c rewinds to the moment` | Rewound at frame 60, an attempt comes back to frame 0 on the moment's hash, and plays on to the first attempt's hash. |
| `21d watch plays the replay's run` | Watching plays both sides' commands to the replay's end (480 frames), twice to the same hash. |
| `21e the other side held still` | With the opponent switched to hold still, the next attempt plays no commands back and ends elsewhere; switched back, it has the first attempt's hash again. |
| `21f saved and reopened` | Save as a scenario writes the scenario as launched under its own id (no goals, the Zerg side still the replay's); opened to be played, it is a saved one and an attempt has the first attempt's hash. |
| `21g played as the other side` | Play as the other side opens a new game of the scenario played as the Zerg side, straight in Try and never saved, the Terran side's commands played back. |
| `23a hands over on the frame it drifts` | `handover`: the `cut` scenario with the Zerg side also selecting a Hydralisk the position doesn't have at frames 10, 12 and 14. On frame 14 three of its four commands naming units were dropped, so it hands over to its end (hunt): the attempt's `playback` note has the side handed over at frame 14, 1 command played and 3 dropped (its attack-move at frame 24 isn't followed), and units sent on by the hunt. |
| `23b the same in another attempt` | Try again hands over at frame 14 and has the same hash at frame 240. |
| `23c rewound past the handover` | Rewound at frame 200 to a keyframe after frame 14, the attempt plays on to the first attempt's hash, handed over at frame 14. |
| `23d tried on from after the handover` | Tried on from frame 100 of the attempt reviewed, the side stays handed over (at frame 14) and the attempt has the first attempt's hash at frame 240. The review's playback never loses its place (no `playbackLost` note). |
| `23e tried on from before the handover` | Tried on from frame 8, the side hands over at frame 14 again and the attempt has the first attempt's hash. |
| `23f flipped to the replay and back` | Flipped to the replay's run at frame 240 and back, then sought to frame 0 and to 240 again, the attempt has the first attempt's hash, its playback following along without losing its place. |
| `8a saved without goals` | `nogoals`: the muta sample opened on its setup with every goal removed saves over its file with no goals. |
| `8b reopens` | That file opens again. |
| `6 log hygiene` | The game log written during the run has no `Long frame`, `OnIllegalNetRandCall`, `panicked` or `Could not find` line, and there is no new BlizzardError dump or `latest_crash.dmp`. |

Comparing two scenarios: units are matched by owner and type, nearest first, so indexes may differ;
a unit may stand up to 4 map pixels (x and y distances summed) from where it was; every other field
(hit points, shields, energy, the order, every state) must be equal, the indexes a unit names others
by (`loadedIn`, `attachedTo`, `builder`, `rally.unit`, an attack order's target) compared through
the matching, as are the tags a recorded side's recording gives units by their indexes (`unitTags`). Players, resources, cheats, camera, map, game type, seed, luck, vision, areas, goals,
reference run and moments must be equal, and the creep equal tile for tile.

## Reading a failure

- A diff line reads `unit #12 Siege Tank (sieged) [type 30, owner 0] at (2700, 3300): 'hangar' 4 -> 3`:
  the unit by its index in the first scenario, then the field, before and after. `missing` and
  `extra` are units with no match; a unit that changed type shows as one of each.
- `22a`/`22b` failing on an untouched unit means Save captured it afresh rather than as it was read:
  look for `the position was edited: N units saved as they were read` in the game log, and at what
  a capture reads of the unit at opening against what it reads at the save (see `is_untouched` in
  `game/src/bw_scr/sandbox/scenario.rs`). `22c` failing on the way back means the rebuild didn't
  queue it (`way back ... wasn't queued` in the game log).
- `3a` failing alone means the rebuild or the settle doesn't make the fixture's units what it says
  (or the capture reads them back differently); `3c` failing too means it isn't even stable from
  the game's own save. Look at the game log's `Sandbox scenario:` lines for the rebuild and settle.
- `2 settle` lists each state given up on as the scenario unit's index, the goal and why.
- `4`/`24b`/`24e` failing on the hash means the setup kept as the game leaves it is not what comes back:
  some state the snapshot misses. The rollback skill's snapshot-range notes apply.
- `9*`/`10*` failing with different hashes means a run doesn't play back as it was run: a command
  kept on another frame than it ran, the synced RNG seeded elsewhere, or state the snapshots miss.
  The game log's `Sandbox session:` lines give each run's start, end, seek and rewind with their
  hashes. `9a`/`10d` failing on the start hash means the start differs between launches, or between
  the builder and a launch to play.
- `16a` failing on the hash alone, with `9*` passing, means the simulation of the Terran fixture
  changed (the fixture, or what the game makes of it): check that the change meant it, then take
  the new hash. `16a`/`16b` failing on a `Long frame` means a call of the game loop ran too much of
  the follow-through, or something else at open did. `16b` ending elsewhere than `16a` means a
  stretch of the follow-through doesn't come back as it was kept (the game log warns `came back at
  frame N hashing ...`), or the position reviewed put back between stretches leaks into the run.
- `14*` timing out on `no sandbox game` means the game is gone, most likely crashed: `6` then lists
  the crash dump, and the game log's `[CRASH]` lines give the address. State the game keeps outside
  what the sandbox puts back (the observer UI's research records, say) reaches a later step of the
  run as something that no longer holds.
- `7b` lists the attempt's outcome and events (each kill and loss the goals counted, with its
  frame); the judge doesn't log, so a loss counted wrongly is found from the events and the unit
  that changed type or went at that frame.
- A `run`/`setup` failure is the harness itself (no instance, no debug DLL, no map): the message
  says which. The map is found by the scenario's hash among the listed maps; upload The Gardens if
  the dev database lacks it.
- `17*`/`18*` failing on hashes with `9*` passing means the recorded sides play back otherwise from
  one run to the next: their playback (`Sandbox session: ... commands played back` lines and the
  `playback` notes) differs between runs, or it reads something kept outside the game's state. A
  fallback count of 0 where one is expected (`18b`) means the units weren't idle: the game's own
  guard order has them fighting already.
- `19*` failing on hashes with `17*` passing means the rules decide otherwise from one run to the
  next: compare the `rules` notes, and look for what they read that a command changes at once or
  that the run's keyframes don't keep (see the module docs of `game/src/bw_scr/sandbox/rules.rs`).
  A reaction counted 0 in `19c` means the units never met: check where the Marines and the Wraith
  went with `--only rules --keep`.
- `20*` failing on the level with the Try passing means the attempt's tally differs from the
  builder's: compare the `level` of the attempts and the `headline` the session notes.
- `21*` failing on hashes with `17*` passing means a replay side plays back otherwise from one run
  to the next: compare the `playback` notes, and the game log's `Sandbox playback:` lines (a side
  handing over early to its end because the run drifted from the replay's is logged there).
  `21g` timing out on `no game took the place` means the swap never reached the app: look for
  `asked to practice` in the app log.
- `23*` failing on the handover frame means the drift is judged otherwise (see `Following` in
  `game/src/bw_scr/sandbox/playback.rs`). Hashes failing in `23d`-`23f` with `23a`-`23c` passing
  mean an attempt played back no longer brings its playback of the opponents to where it stood: a
  `playbackLost` note names the frame where the playback gave other commands than the attempt
  kept.
- Re-run one case with `--only <name> --keep` and look at the game it leaves.

## The fixtures

`common/sandbox/round-trip-fixtures/`, on The Gardens, each with a `description` saying what it
holds. `common/sandbox/round-trip-fixtures.test.ts` reads each back with `readSandboxScenario`,
checks that between them every unit state field, every order kind and the variants below are
covered (a new format field stops it compiling until a fixture holds it), and
`game/src/sandbox_scenario.rs` reads them on the DLL's side.

| Fixture | You / computer | Holds |
| --- | --- | --- |
| `terran.json` | Terran / Zerg | training queue, rally to a unit and to a point, Nuclear Silo with a nuke, an addon being built, a building an SCV builds (one carrying minerals), a building no SCV builds, carrying minerals and gas, loaded in a Dropship and a Bunker, sieged, Spider Mines, lifted, research (tech) and upgrade, research in a building with an addon and in an addon, stim, cloaked Ghost and Wraith, parasited, blinded, kills, hold, patrol and move orders; the Zerg side recorded (a right click on a Zergling), staying when its recording ends |
| `zerg.json` | Zerg / Terran | Larvae, a Hatchery morphing to a Lair, Egg, Cocoon and Lurker Egg, a building being made, upgrade and research, burrowed Zergling, Lurker and Drone carrying minerals, loaded in an Overlord, carrying gas, gather and attack-unit and attack-move orders, parasited, kills, rally to a point, creep, and creep no building spreads; an area, and the Terran side recorded (a selection, an attack-move and a right click on a Marine, a control group) to attack-move to it when its recording ends |
| `protoss.json` | Protoss / Terran | training queues, rally to a point and a unit, upgrade and research powered by a Pylon, loaded in a Shuttle (a Probe carrying minerals among them), a Reaver's and a Carrier's hangars, a Photon Cannon and a Pylon warping in, carrying minerals and gas, parasited, blinded, kills, hold |
| `drift.json` | Terran / Zerg | what a rebuild doesn't bring back exactly as saved: a Marine and a Wraith partway along their patrols, their way back elsewhere; Wraiths and Mutalisks stacked over one another, which the game pushes apart as it runs; a Firebat and a last Zergling for `untouched` to order and erase |

What the format can hold that the fixtures leave out, and why, is listed in the module doc of
`game/src/bw_scr/sandbox/scenario/capture.rs` and below:

- A Nuclear Silo training its nuke (`training: { queue: [14] }`) and a Silo holding one can't share
  a fixture's single Command Center; the held nuke is covered, the one in training only by unit tests.

A unit is made at rest where it was saved, so one placed by hand where the game wouldn't leave an
idle unit (its box over a cliff edge, or overlapping another unit) stays there through the settle;
the Marine at (2900,3150) and the Reaver at (3000,3200) stand on such spots.
