---
name: rollback-soak
description: Soak-test the rollback engine against production replays - play prod games plainly and under randomized rollback-harness settings (forced depth, per-player late commands, snapshot spacing, vision, x64/x86) and check every confirmed frame's state hash against plain playback, then triage any divergence or crash down to the unsnapshotted state behind it. Use when asked to soak/stress-test rollback, hunt rollback desyncs, validate a snapshot-range change, or reproduce a rollback divergence from a replay.
---

# Rollback soak testing

Rollback bugs (desyncs, crashes) almost always reproduce from a replay: re-simulating frames from a
restored snapshot must give exactly the state plain playback gives. The soak plays many prod
replays both ways and compares, frame by frame, the fingerprint the harness and the probe already
log (RNG words, minerals/gas, trigger timer, player types, `state_hash`).

It exercises the snapshot/restore/re-simulate engine (`game/src/rollback/`) through the replay
harness (`rollback_harness.rs`). It does **not** exercise live-only paths: `rollback_live` pacing,
prediction, the relay, live leave timing. It does reproduce the shapes live ticks take when turns
run late (`rollback_harness/live_shapes.rs`), and the runner gives half its runs some of them:
`SB_ROLLBACK_HARNESS_STALL=<every>:<ticks>[:<release>[:<ids>]]` withholds players' turns until
that many ticks have stalled at the prediction limit (`SB_ROLLBACK_PREDICT`), each stalled tick
entering BW's step with the turn receive finding nothing; `SB_ROLLBACK_HARNESS_CATCH_UP=<frames>`
is how many extra frames a tick then steps to catch up; `SB_ROLLBACK_HARNESS_MID_TICK=1` makes
a tick learn of commands between its steps rather than before it plans. The harness CSV's
`stalled` and `frames_behind` columns show them. A replay also has no local player, so code that depends on
the local player only runs when a run sets `SB_ROLLBACK_HARNESS_VISION` (the runner randomizes it).
Nor does it have a local selection unless a run sets `SB_ROLLBACK_HARNESS_SELECT=<frames>` or
`SB_ROLLBACK_HARNESS_OWN_SELECTIONS` (below; the runner adds one or the other to most vision runs). Every that many frames it selects one of the vision player's
eggs or a group of their other units, and the frames between often select a unit of theirs the
moment it appears, on its own or added to the selection, so restores go back to before a selected
unit existed. While the game steps, it also makes that player the local
player, so step code that only runs for the local player's selection runs too: a selected egg
hatching selects its second zergling, and the debug log notes each such addition, along with the
units a tick gives back to the selection once the re-simulation has created them again. Selections stick
to what the game's UI could make (an egg only on its own, no buildings in a group). Anything else
crashes SC:R's status panel renderer in `PrismRenderer_draw`, whatever rollback is doing.
`SB_ROLLBACK_HARNESS_OWN_SELECTIONS=<turns>` replaces those random selections with the vision
player's own ones from the replay (plain, shift-add, shift-remove and hotkey recalls), made through
the select hook as the person's while the frame `<turns>` before the command runs is shown. Their
selections then send commands as a live person's do, so the engine's after-rollback reconcile and
its estimate of when a selection's command has run get exercised; random selections never reach
them. It's the knob for reproducing a selection crash from the player's own replay. A command that
leaves the local selection exactly as it is gets skipped: it's the game catching the simulation up
with one of its own changes, like taking a drone that started a building out of a group.
It also makes the player's control group assigns and adds through the code a live game keeps
unrun group changes with (`bw_scr/sent_group_changes.rs`), so a recall mirrored before the replay
has run such a change selects what the change leaves the group holding. Sixteen frames after the
replay runs each change, the mirror compares the group the simulation holds with the units it
worked out. Grep the game log for `group changes so far` (a running tally, every 10 changes) and
for `left it holding`: an info line is a unit the person had selected that was gone from the
simulation's selection by the time the change ran, which is expected; a **warn** line is a group
the game's rules filled differently than `group_after_change` models, which is a bug in that
model.

Everything here lives in this skill's directory; data goes to `.claude-scratch/rollback-soak/`.

| File | Purpose |
| --- | --- |
| `soak.mjs` | The runner (queue → plain run → K harness runs → compare → keep failures) |
| `triage.py` | Outcome counts + each failure's config and nearest `player_types` change |
| `cmds.mjs` | `node cmds.mjs <rep> <from> <to>` — a replay's commands in a frame range |
| `clean-stop.sh` | After killing a runner: kill its Electron/games (only those), rerun unfinished games |
| `pin-dlls.sh` | Build both arches (`bench-dll` profile) and pin them for the soak |
| `diff-dumps.py` | Diff two processes' `SB_ROLLBACK_DUMP_FRAME` dumps, pointers normalized |
| `desync-diff.mjs` | Find where a live game's log leaves plain playback; diff two unit or bullet tables |

## Setup

1. **A branch with the harness tooling.** Needs `SB_ROLLBACK_SOAK` (`game/src/rollback_soak.rs`:
   unpaced playback, writes a done-file and exits at the replay's end) and the app's dev-only
   `SB_GAME_DLL_DIR` (`app/game/active-game-manager.ts`). All of it is debug-assertions only.
2. **Dev stack**: Node server, Rust server, renderer dev server (`pnpm run dev`). See the
   **dev-env** skill. Then `pnpm run build-app-main`: the Electron main process runs a prebuilt
   bundle, so app TS edits do nothing until it's rebuilt.
3. **Pin the DLLs**: `bash .claude/skills/rollback-soak/pin-dlls.sh`. Re-pin after any game change
   you want soaked, and restart the runner, which only reads the DLLs at launch.
4. **Accounts/settings**: runs log in as `claude-1`/`shieldbattery` and copy settings (StarCraft path)
   from `session1` (`--settings-from <session>` to change). Each worker gets `SB_SESSION=soak-N` and
   CDP port `9300+N`.
5. **Prod access**: replays come from `http://sb-prod/internal/games/:id/artifacts` (tailnet). The
   queue comes from the prod DB MCP.

Each worker keeps one app running and logged in across its runs. A run's game environment (the
harness config, the done-file path) goes through the app's dev-only `SB_GAME_ENV_FILE`, which it
re-reads before every game launch; the app only restarts after a launch problem, a crash or
timeout, or a switch of architecture. That needs a main bundle built with that support
(`pnpm run build-app-main`).

Launches already keep out of the user's way. The app gets `--hidden` (no window; CDP still drives
it), and games get `SB_APP_BACKGROUND=1`/`SB_GAME_BACKGROUND=1` (opens behind other windows, never
takes focus or touches the cursor).

## Building a queue

`queue.tsv` in the data dir: `gameId<TAB>source<TAB>type<TAB>seconds<TAB>players`, one game per
line. The runner skips games already finished in `results.jsonl`, so appending is safe. The DB MCP
returns at most 100 rows per query, so add batches. Exclude UMS. Prefer variety:

- **Games with computer players**: AI state is simulation state the snapshot must cover, and
  human-only games never exercise it. Computers are `config->'teams'[*][*].isComputer`.
- **Long team games** (matchmaking `topVBottom`, 4-6 players) for volume of commands and leaves.
- **Older games** (45-120 days) for map variety.

```sql
SELECT g.id, g.config->>'gameSource' AS src, g.config->>'gameType' AS typ, g.game_length/1000 AS secs,
  (SELECT count(*) FROM jsonb_array_elements(g.config->'teams') t, jsonb_array_elements(t) p) AS slots
FROM adjutant_diagnostics.games g
WHERE g.start_time > now() - interval '120 days' AND g.game_length > 360000
  AND g.config->>'gameType' <> 'ums'
  AND EXISTS (SELECT 1 FROM jsonb_array_elements(g.config->'teams') t, jsonb_array_elements(t) p
              WHERE (p->>'isComputer')::boolean)              -- drop for human-only games
  AND EXISTS (SELECT 1 FROM adjutant_diagnostics.game_users gu
              WHERE gu.game_id = g.id AND gu.replay_file_id IS NOT NULL)
ORDER BY md5(g.id::text || 'batch-salt') LIMIT 100
```

Use the slot count as `players`. Delays and vision pick storm/player ids below it, and an id with no
commands just adds nothing.

## Running

```bash
D=.claude-scratch/rollback-soak; S=.claude/skills/rollback-soak
node $S/soak.mjs --workers 5 --configs 3 >> $D/soak.log 2>&1   # run_in_background
python $S/triage.py
touch $D/STOP          # finish current runs and stop; delete STOP before the next start
```

- Throughput with 5 workers: roughly 40-55 games/hour (about 250-300 game frames/s per instance, unpaced).
  The workstation copes with 5 soak workers plus about 3 repro instances. Beyond that, logins start
  timing out (`runner error: page.waitForFunction`).
- Watch with a Monitor on `soak.log` filtered to `FAIL|PLAIN|runner error|finished|retrying`. Pass
  lines are noise.
- To restart a runner (new DLLs, runner edits): stop its process, `bash $S/clean-stop.sh [ids to
  rerun]`, start again. The runner reads the queue once at start, so appended games also need a
  restart.
- Runs pause while the rollback bench lock (`.claude-scratch/rollback-bench/lock`) exists.
- Storage stays small. Passing runs delete their CSVs (about 300 bytes/frame) and passing games
  delete their replays; only `failures/` keeps artifacts.

## How a run is judged

- `pass`: every confirmed frame's fingerprint matched, and confirmed frames reached within 24 of
  the plain run's end.
- `mismatch`: the first differing confirmed frame, plus the fingerprint columns that differ.
  `state_hash` alone means a small divergence; RNG or `player_types` too means a large one. The
  `*_hash` component columns say which part of the state the divergence is in (units, bullets,
  economy, supply, tech, or frame+RNG). A `--baseline` CSV must come from a DLL with the same state
  hash, which these columns are part of.
- `crash` / `timeout`: the game log tail and a fresh `latest_crash.dmp` are kept. That dump file is
  shared by every session, so it's only trustworthy right after the crash.
- `error` (Electron/launch problems) and games that exit before simulating a frame are retried, not
  reported.
- Rows after the present first reaches the replay's last frame aren't compared. BW stops stepping
  an ended replay and that state isn't snapshotted, so later re-simulations stall a few frames
  short. This is harness-only.

## Triage

**1. Make sure it's the engine, not the harness.** The harness models live netcode from a
replay, and wherever the model differs from live it can produce divergences no live game would.
- **Check what the run's inputs were doing near the frame** with
  `node $S/cmds.mjs <rep> <from> <to>`. Leaves are worth a close look: a leave is irreversible (the
  engine drops older snapshots), so if the harness applies one at a different point than live does
  (live waits until every slot's earlier turns are known; see `InputTable::take_due_leaves`), late
  commands from before it are stranded. Observer leaves don't change `player_types`, so triage's
  nearest-leave column misses them.
- **Work out the effective config.** Delays on a storm id that issues no commands are no-ops. A
  mismatch with only no-op delays means pure forced-depth re-simulation diverged: a snapshot hole
  with no late input involved, which is the clearest case of a real engine bug.
- **Compare arches.** Rerun the same config on the other architecture (`--arch`). A divergence on
  only one points at a range whose analysis or size differs per arch, **or at SC:R itself**: the
  32 and 64-bit builds don't simulate every game identically (the AI reads `units.dat` cost arrays
  at the "None" id 0xE4, one past their end, and the bytes there differ per arch). A harness run
  is only meaningful against a plain run of its own arch. The runner arranges that for random
  configs, but a `--baseline` CSV must come from a plain run of the `--arch` you repro on. To tell
  the two apart, compare the harness run against a plain run of the same arch (`--plain-arch`, no
  `--baseline`). If that passes, rollback is innocent.

**2. Reproduce fast.** Rerun the failure's config from shortly before the frame, ending soon after,
against the saved baseline:

```bash
node $S/soak.mjs --workers 1 --configs 1 --replay-file $D/failures/<dir>/replay.rep \
  --baseline "$(ls $D/failures/<game>-baseline/*.csv)" --arch x64 --worker-base 30 \
  --fixed-env "SB_ROLLBACK_HARNESS=8,SB_ROLLBACK_SNAPSHOT_SPACING=1,SB_ROLLBACK_HARNESS_FROM=<f-120>,SB_ROLLBACK_SOAK_UNTIL=<f+80>" \
  --results $D/investigate/repro.jsonl
```

`;` stands in for `,` inside a value (`SB_ROLLBACK_DELAY=0:2;3:6`), in `--fixed-env` and `--env`
alike. The baseline must be from the same arch as `--arch`; the failure's `info.json` says which
arch its game played on. This takes about 20 s, versus
minutes for a full replay. A run with `SB_ROLLBACK_SOAK_UNTIL` is judged up to that frame, so
`pass` means it stayed clean that far.
Repeat it a few times to tell a deterministic failure from a flaky one. Use a distinct
`--worker-base` per parallel repro.

**3. See what diverged.** Add `--env SB_ROLLBACK_DUMP_FRAME=<f-2>-<f>`, which dumps both the plain
and the harness run, then compare them with
`python $S/diff-dumps.py <plain stem> <harness stem> 100000` (stems are `%APPDATA%/ShieldBattery-Local/logs/rollback-dump-<frame>-<pid>`).
- **Cross-process noise to ignore**, already present at frames that still match: `images`,
  `sprites`, `fow_sprites`, `ai_regions`, `unit_query_scratch_marks`, `sync_data`, map tile ranges,
  and words whose only difference is the upper dword (each process's heap address high bits,
  left in struct padding).
- **What matters** is what's new at the mismatch frame: units, orders, paths, unit query results.
  BWAPI's order list decodes order ids.

**4. Find the hole.**
- `SB_ROLLBACK_AUDIT_FRAME=<f>` writes the static `.data` words outside the snapshot that differ
  between the first and the last simulation of `f`. Run it at a control frame too, well before the
  divergence, and keep only the offsets unique to `f`.
- Then bisect with `SB_ROLLBACK_EXTRA_RANGES=<hexoff>+<hexlen>,...` (exe offsets): all candidates,
  then halves, then pairs. **A hole can need several pieces together**: a cache and the key it
  was computed for, say, where restoring either alone still fails.
- Some static state is render or heap bookkeeping that crashes the game when restored. If a
  candidate set crashes, bisect the crasher out rather than giving up on the set.

**5. Identify and fix it.**
- Hand the confirmed offsets to an Opus subagent with the BinaryNinja MCP. Have it confirm first
  that the open database is the build the game ran (offsets only line up with the same build).
  Ask for: names, the whole object's extent, writers/readers (is it
  simulation?), the mechanism, and how samase_scarf can locate it on both arches.
- **Check the pinned samase_scarf rev's `Analysis` first.** Its compare dumps
  (`tests/compare/<build>-{32,64}.txt` in the cargo checkout) list every analysis result, so the
  global may already be found. Then the fix is a wrapper in `game/scr-analysis/src/lib.rs` plus a
  range in `game/src/rollback/ranges.rs` (`RangeKind::Block { offset, len }` handles an object the
  analysis resolves only part of).
- Verify on **both** arches with the fixed DLL and no extra ranges, then rerun the failed games in
  the soak at full length.

**Validating the pipeline itself.** After changing the runner or the harness, rebuild with a range
that's known to matter removed from `ranges.rs` (one added for a past divergence, with the replay
that showed it) and confirm the soak reports a mismatch.

## Live desyncs

A client the relay evicts for a desync logs the last 64 confirmed report positions (every 8th turn)
with their hash components, in one `Desync evidence` block, and writes the units at the newest one
to `desync-units-<game id>.csv` next to the game log, plus every bullet at each of the last 16
positions, with its sprite and linked images, to `desync-bullets-<game id>.csv`; bug reports include
the newest of each. A
game that ends normally logs the same block at debug level, and the `Sync probe:` lines of a game
that rolls back are its confirmed report positions, every 240. All of it describes confirmed state,
which plain playback of the game's replay reproduces frame for frame. To find where a live game
left it:

```bash
# Plain playback with SB_ROLLBACK_PROBE=1 writes a probe CSV with every frame's components.
node $S/desync-diff.mjs shieldbattery.log rollback-probe-<...>.csv [--game <game id>]
# A plain playback's own game log works too, at Sync probe resolution (every 240 frames).
node $S/desync-diff.mjs shieldbattery.log plain-game.log [--game <id>] [--plain-game <id>]
```

A game log keeps several launches. The live side reads the last one or the one `--game` names; the
plain side reads the one `--plain-game` names, else `--game`'s if that log has it, else its last.

It prints the last agreeing report position and the first differing one with the components that
differ. Then run the replay plainly with `SB_DESYNC_UNITS_FRAME=<frame>` (debug DLL) to write the
units at the table's frame, and compare the two tables (the order the units were hashed in, then
each unit):
`node $S/desync-diff.mjs --units desync-units-<game id>.csv desync-units-<game id>-frame-<frame>.csv`.
Live positions count turns, which can run ahead of frames (a paused game takes turns without
advancing frames), so the comparison goes by frame.

For the bullets, run the replay plainly with `SB_DESYNC_BULLETS_FRAMES=<first>-<last>` (debug DLL)
to write the same table for a range of frames to
`desync-bullets-<game id>-frames-<first>-<last>.csv` next to the game log (position == frame
there), and compare by frame:
`node $S/desync-diff.mjs --bullets desync-bullets-<game id>.csv desync-bullets-<game id>-frames-<first>-<last>.csv`.
Each position gets a summary line, then the bullets only one side has (with their sprite and
images) and the sprite/image differences of matching bullets. It also lists anomalies in the live
table (a sprite outside the `sim` pool, a foreign image, selection bits, a flash timer); give it the
live table alone for just that. A bullet in state 5 (Dying) stays in the list until its sprite has
no images left, so for a bullet one side holds longer, read the images column: a non-`sim` pool, a
non-`own` parent, or a script position behind the other side's.

## Winding down

Stop the runner (or `touch STOP` and let it finish), `bash $S/clean-stop.sh`, stop the dev servers
you started, and delete `rollback-dump-*` / `rollback-audit-*` files your investigations left in
`%APPDATA%/ShieldBattery-Local/logs` (dumps are about 5 MB each). Keep `failures/` and
`results.jsonl` until the findings are written up.

## Gotchas

- Python text-mode writes turn LF into CRLF on this machine, and rustfmt then fails with "Incorrect
  newline style". Read and write files as bytes.
- Git Bash mangles `rev:path` arguments (`git show origin/master:path`). Use a worktree, or
  `MSYS_NO_PATHCONV=1`.
- `rm -rf` after a `cd` with a relative glob is blocked by the safety check. Use absolute paths.
- Don't run `node -e "import('./soak.mjs')"` as a syntax check on an old copy. It used to start a
  second runner on the same sessions. The runner now only starts when executed directly; use
  `node --check`.
