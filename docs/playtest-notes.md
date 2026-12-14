# Playtest notes

## 2026-10-28 - tunnel smoke test (automated, Task 13)

Scope: `npm run playtest`, 4 headless Chrome sessions (agent-browser) on the quick-tunnel URL. NOT the 15-min round and NOT a phone-hotspot test; those belong to the owner's kill test.

- Script: build + server + tunnel up, URL printed (not timed precisely; well under 90 s incl. client build). Ctrl-C (SIGINT) stopped both processes; port 2567 free afterwards.
- Join: all 4 (`?name=A..D`) joined and each saw `state.players.size == 4`.
- Start: Space (keydown, then keyup ~1 s later, dispatched on window) in one client; every player then had an active delivery offer (offers are false in the lobby).
- Join latency was long (25-40 s per session), but HTTP/map over the tunnel was fast (root 0.4 s, 155 KB gzip map 0.1 s). The machine had load average 8-15 and 4 headless Chromes; this is believed to be test-rig load, not the tunnel. An earlier attempt with 4 parallel opens produced server `Error: seat reservation expired` and "No se pudo entrar" on the clients: when the client's main thread is starved between matchmaking and the WebSocket connect, the seat (default 15 s) expires. Worth watching on a slow phone.
- Client reconcile counter reached 2971 after ~2 min idle (the prediction reconciles on every ack, not a correction count); `snaps: []`, `maxBlend: 0`, so no visible correction snaps.
- Not observed: perceived lag during movement, kill-steal, car-jack, pistol, respawn, results/play again, phone on a different network. Owner to check in the kill test.

## 2026-10-29 - bots and pacing: perf and feel check (automated, Task 5)

- Perf (`shared/test/bots-perf.test.ts`): 1 idle human + 5 bots, real map, 900 s of `playing` = about 1.7-2.1 s at load ~8 (budget 3000 ms). Under load 20+ it reads 2.8-3.6 s (the 4-human baseline in `traffic.test.ts` also slows from 1.2 to 1.7 s), so a red here under heavy machine load is noise; re-run when `uptime` is below ~10.
- Hot spots found and fixed: (1) `nearestNode` was a linear scan on every A* call (now a 100 m grid, same result); (2) walkers re-sampled a straight line to a goal up to 500 m away every tick (shortcut now only within BOT_WALK_MAX, 4 m samples); (3) A* open list was a linear scan (now a binary heap, same tie-break).
- Real bugs found by the feel run (headless sim, 600 s, 3 seeds, idle human): on-foot bots planned one-way-respecting paths (25-node detours, oscillating in place for 50+ s) -> walkers now ignore one-way; the "skip passed nodes" step could aim a walker through a building -> only skips when the line is clear; cars with the target behind them reversed at full lock for minutes -> now drive forward while turning round (throttle 0.3).
- Tuning: `BOT_CAR_SEARCH` 40 -> 120. There are 0 parked cars inside the 450 m mission area (parked cars spread over the whole map; only AI cars drive there), so with 40 m bots stayed on foot ~60% of the time and the timers (which assume 12 m/s) expired on them.
- Final sim numbers (600 s, 5 bots + idle human, seeds 7/8/9): deliveries by bots 2/3/0; shots 49/41/61, kills 11/9/9, jacks 6/5/8; longest stationary bot with a goal 5.7 s (reverse/unstick), mostly under 4 s.
- Live check (production server, 1 tab `?name=A&debug=1`, Space dispatched via eval, 192 s): 5 bots in the lobby, round started, bots picked up 6 packages, jacked 6 cars, 13 shots, 3 kills, 2 cars exploded (about 1 kill/min); 0 deliveries by bots in that window; longest stationary bot with a package/offer 2 s; no bot stuck. Port 2567 freed afterwards.
- Open: bot delivery rate is low (0-3 per 10 min across 5 bots). Walking 300 m takes ~67 s, the same as the whole package timer, and cars in the area are only moving AI cars. Candidates: spawn parked cars near the hot zone (AI_CENTRE_SHARE-style), or give bots a car at round start. Not done (outside Task 5 constants).

### Fix round 1 (2026-10-29)

- Perf assertion relaxed to `< 6000` ms (10 s timeout kept); the test also asserts the round is still `playing` and that bots fired at least one shot. Idle-machine time: about 1.5-1.8 s.
- Parked cars: AI_CENTRE_SHARE (70 %) of the 20 parked cars are now placed on road nodes inside the 450 m mission area (test: >= 60 % inside on the real map, seeds 1/7/8/9).
- Sim before -> after (600 s, 5 bots + idle human, seeds 7/8/9): bot deliveries 2/3/0 -> 4/0/0; kills 11/9/9 -> 5/6/4; shots 49/41/61 -> 14/27/22; entered cars 11/4/6 -> 14/16/9; longest stationary-with-goal 5.7 s -> 4.7 s. Cars burning/exploding 13-15 per run (7/4/8 before): bots wreck the new nearby supply, so deliveries did not improve and fights dropped (about 0.5-1 kill/min). Open: bots driving into each other/the human at speed; consider fewer run-over fights in cars or more cars.

### Fix round 2: bots wrecking cars (2026-10-29)

- Diagnosis (600 s x seeds 7/8/9, damage attributed per car per tick; 37 explosions in total): bot driving into a wall/off-road 27, bot into a parked car 8, parked car hit by a bot-driven car 2. No run-over attempts, no AI-vs-bot, no human involvement. Root causes: pursuit aimed at the next far path vertex (cut through blobs and corners), no corner braking, mid-road replans restarting the path at the next node (corner cut), paths starting on the far side of a wall, full-lock circles at speed when the target was off the nose, full-speed reversing (-6 m/s >= CRASH_MIN_SPEED), and no braking for cars/people ahead.
- Fixes (bot-side only): pure-pursuit lookahead along the path; corner braking (BOT_CORNER_SPEED 8 m/s before a turn > 45 deg) and turn-rate speed limit; cars keep their path to a fixed destination (no periodic replan); cars start the path from the nearest node with a clear line; obstacle cone braking (BOT_OBSTACLE_M 8 m + braking distance, +-30 deg) with a swerve-around after BOT_BLOCKED_S 1.5 s; crawl (BOT_CRAWL_SPEED 4 m/s) beside other cars; reverse capped at 4 m/s; first crash drops the goal (BOT_MAX_CRASHES 1); fight run-over only on open road (BOT_RUNOVER_CLEAR_M 10 m, no wall on the line).
- Numbers (seeds 7/8/9): cars exploded 15/13/9 -> 2/3/3; bot deliveries 4/0/0 -> 12/10/9; kills 5/6/4 -> 18/18/12. Extra seeds 1-4: exploded 1/3/1/0, deliveries 7/5/9/7. Longest stationary bot with a goal still 5-6 s (reverse/unstick). Perf test 1.9-2.0 s.

### Fix round 3 (2026-10-29)

- Measurement harness is now in the repo: `npm run bot-sim -w shared -- 7,8,9 600` (args: seeds, seconds). Prints per seed: exploded, bot deliveries, kills, bot shots, and the cause of each explosion.
- Latest (seeds 7/8/9, 600 s): exploded 2/2/4, deliveries 3/8/5, kills 11/10/10. Seeds 1-4: exploded 1/4/1/4, deliveries 5/9/6/3, kills 17/11/12/6. (Numbers move a little with every behaviour change; the bar is exploded <= 4, deliveries >= 3, kills >= 4.)
- Safety: the swerve keeps the people check on (a walker in the cone cancels it and brakes) and crawls below BOT_SWERVE_SPEED 3 m/s (< RUNOVER_MIN_SPEED 4). A human car or walker blocking a bot for 5 s makes it back off and wander elsewhere for 8 s; it never rams or jacks them.

## 2026-10-29 - feedback pack: perf and end-to-end check (Task 5)

Production build, server with `MG_DEV_TELEPORT=1`, 1 headless tab `?debug=1&name=A`, 5 bots, keys/pointer dispatched via eval. Audio cannot be heard headless; evidence = `__audio.playedLog` (polled every 100 ms), `__fx.activeCount()`/`__fx.shakes`, `__hud.callout()`/`__hud.feedback()`. Added two debug-only probes for this (`__fx.shakes`, `__hud.feedback()`).

- Silence on disconnect: while driving (engine entry present), `__net.room.connection.close()`. Reconnecting window 92-1252 ms: no engine/fire log entries. After reconnect a new car + W gave `door, engine` again. Pass.
- Explosion: `carExploded` (twice): `explosion` log entry, shake `{px:6, ms:250}`, `activeCount` 67 -> 85 then back to 67; screenshot ~3 s later shows the scorch disc and skid marks (flash is over by then). Pass.
- Crash: `crash` log entries + own shake `{px:4, ms:150}` at speed 22 m/s. Death shake `{5, 200}` seen. Sparks are not separately observable headless (counted in `activeCount`). Pass.
- Hit feedback: vignette timer set on hits on me (26 in the run), white X timer set on 38 of my landed pistol hits. Pass.
- Callouts: `¡A laburar!` 8.7 s after the round-start Space, `¡Lo bajaste!` on a kill. Pass.
- Sounds seen in `playedLog`: beep, go, engine, door, crash, fire, explosion, shot1/2/3, punch, death, death_me.
- Perf, 223 s firefight run (18 cycles: teleport next to a bot, shoot 4 s, enter a car, drive 5 s; 2 explosions, 11 deaths, 38 hits), rAF deltas: average 55.2 fps, p99 frame 50 ms, worst 717 ms (a single stall; the page also ran a 100 ms probe and teleports). Idle 59.3 fps on the same machine (load 5-8). `activeCount` min 60 / max 102 / last 61 (bounded, back to baseline after each explosion). Console errors: 0. Earlier 160 s mixed run: 54.8 avg (includes pauses while the tool was driving the page), `fxMax` 99.
- No particle reduction made: 55.2 is at the bar, with the headless software renderer and the probe overhead counted against it. If a phone struggles, lower the particle pool sizes first.

### Fix round 1 (Task 5 review, 2026-10-29)

- Tests: `npm test` passes (workspaces 157 / 14 / 68 / 19 tests) and `npm run typecheck` reports 0 errors (controller run).
- Delivery callout: not observed live (unit-tested only).
- How 55.2 was computed: 1000 / mean of the rAF frame deltas over the 223 s run (12303 frames, first 10 skipped), not frames / wall seconds. Frames / seconds would weight long stalls the same way here, but it was not cross-checked.
- Earlier 160 s mixed run: 54.8 avg (fxMax 99), below the bar. Open margin risk: at the bar, thin margin; on slower machines reduce particle pools first. Not settled.
- `shakeLog` bookkeeping is now gated on `?debug=1` (no always-on work in production).

### Final review fixes (2026-10-29)

- Perf change: decal layer (blood, pools, scorch, skids) redrawn at most every 100 ms; particles (blood, sparks, debris, fire, smoke) are pooled Images of one pre-rendered disc texture instead of Graphics circles. Effect caps and durations unchanged.
- Method as Task 5 (production build, `MG_DEV_TELEPORT=1`, `?debug=1`, ~200 s, 17-21 teleport/shoot/drive cycles), but the machine was loaded (load avg 7-9, Blender running), so back-to-back A/B:
  - Before (old effects.ts): mean-delta fps 41.2, median 59.9, mean excluding frames > 250 ms 54.6 (43 stalls), p95 33 ms, worst 7.9 s, fx active 0-60.
  - After: mean-delta fps 47.2 (an earlier identical run 48.3), median 59.9, excluding stalls 54.6 (54 stalls), p95 33 ms, worst 1.9 s, fx active 60-86, 0 errors.
  - Not reached: average >= 58 fps. The non-stall mean and median are unchanged, so effect drawing was not the limiting cost here; the average is dominated by multi-hundred-ms stalls from the loaded host (and the 33 ms p95 frames), which also appear idle. Needs a re-run on an unloaded machine.

## 2026-11-04 - turf wars stage 1: end-to-end, perf, empty-world pause (Task 9)

Production build (`npm run build -w client`), server `tsx src/index.ts` on 2567 (free before, stopped and confirmed free after) with `MG_DEV_TELEPORT=1` and a temp `MG_WORLD_FILE`; two agent-browser sessions (`Ana`, `Beto`), `?debug=1`. Phaser ignores synthetic keydown from the tool, so keys/mouse were dispatched via eval (`KeyboardEvent` with keyCode, `MouseEvent` on the canvas). Debug-only helpers added: `dev:advance {seconds}` (advances the turf clock, runs a turf tick) and `dev:teleport {x,y,exact:true}` (stand on the point itself: built-up blocks have no free circle for the normal snap to find).

- Register + code + crew: name `Ana` -> code screen -> `Crear banda` `Los Pibes`: 3 starting blocks, HUD `Banda $0 · 3 manzanas`. Pass.
- Take a neighbour bot-gang block: teleported into `Diagonal Salta entre Juncal y Córdoba` (Los Rulos), T -> `Tomando ...`, 2 defenders spawned; held it and shot the defenders (pointer aim + held mouse via eval, defenders respawn every 20 s) -> owner became my crew, 4 blocks. Pass.
- Shop: advanced 15 h for income ($1205), bought all three from the panel: ammo (2 -> 26 rounds), vest (health 100 -> 150, armour), block defender (hire stored on block 345 for 24 h). Bank $1205 -> $55. Pass.
- Lose blocks while offline: Ana closed the tab, Beto (second crew, online) advanced the turf clock in 1 h steps. Raids: 3 (2 won, 1 failed), Ana 4 -> 2 blocks, the 2-per-24 h cap held, home block kept. Pass.
- Restart: server killed and restarted twice with Ana/Beto state in the world file: bank, blocks, hires, clock and crews all kept; browser reload re-logs in from `mg.player`. Pass.
- `Mientras no estabas`: after the offline period the away record is delivered at login (record seen in the world file: lost [363, 345], defended [313], income $521). FOUND A BUG: the panel never showed (`maybeOpenAway` set `awayOpen = true`, then `closeAway()` reset it). Fixed (open after the reset); rechecked: panel shows `Mientras no estabas / Ingresos: $61`. The lost/defended lines were not re-observed on screen after the fix (the record had been consumed by the earlier logins); they are unit-tested in turfHud.
- Found and fixed: every first join logged `@colyseus/schema buffer overflow` (full state > 8 KB default); `Encoder.BUFFER_SIZE = 64 KB` in `server/src/index.ts`. Verified 0 occurrences after.
- Not exercised in the browser: panel button blur, last-member leave text, old turf-map outline clearing (code only, `npm test` green).
- Perf (`shared/test/turf-perf.test.ts`): real map + 820 blocks + 1 human + 5 bots + a live attack with 2 defenders (5 attacks started over the run, 90 %+ of ticks under attack), 900 s of sim in 2351 ms (budget 6000). `blockAt`: 1e5 lookups in 41 ms.
- Empty world: with 0 humans in the sim, `CityRoom.tick` returns early (bots stay put, `world.time` frozen) while the 1 s turf timer keeps Territory running (income/raids/shuffles). A join resumes stepping. Test in `server/test/CityRoom.test.ts`.
- Flaky server tests: see the Task 9 report; both were the test racing roaming bots, not the server.
- bot-sim `7,8,9 600`: seed 7 exploded 2 / deliveries 14 / kills 5; seed 8: 4 / 15 / 5; seed 9: 0 / 9 / 7. Within the bar (exploded <= 4, deliveries >= 3, kills >= 4).

### Zone fix (Task 9 fix round 1, 2026-11-04): presence = block zone, standable anchors

Defect (review): block polygons and the walkable raster are complements, so only ~13 % of walkable ground was "in" a block and 134/200 sampled blocks had no standable point; takeovers needed `dev:teleport exact`. Fix: `zoneAt` = the block containing the point, else the nearest block ring within `ZONE_REACH_M` 12 m (ties to the lower id); 6 standable curb anchors per block in `blocks.json`. Takeover, gang hostility, defenders, shop and HUD use the zone; map painting/hover keep `blockAt`.

- Measured (5000 random points each, real map): walkable points in a zone 97.8 % (blockAt 13.5 %), standable 97.6 % (12.4 %). Anchors: 820/820 blocks have 6 (4920), 0 solid, 4920/4920 clear at WALKER_RADIUS + 0.2 and in their own zone. 1e5 `zoneAt` at walkable points 95-140 ms (budget 200).
- E2E, production build, server on 2567 (free before, stopped and free after), `MG_DEV_TELEPORT=1` used only for plain `teleport` (findFreeSpot snap, no `exact`) and `dev:advance` (income for the shop), temp `MG_WORLD_FILE`; agent-browser sessions Ana / Beto / Caro, keys and clicks dispatched via eval.
  - Spawn: Ana's first spawn headline was her own block (`Corrientes entre Lima y Bogotá — Los Pibes`): crew spawns land on an own-block anchor (the curb).
  - Walk to a neighbour's curb: from the spawn Ana walked ~10 m (W/A/S/D) onto the street beside Los Rulos' `Edison entre Lima y Talcahuano` (717). Standing on the sidewalk, outside the polygon (checked in the page), the headline switched to that block and `Tomar (T)` showed; T started the attack (`Tomando ...`, 2 defenders).
  - Solo holds (5 tries, pistol is one click per shot): progress built from the curb every time (max 12, 37.6, 46.2, 18.3) but failed by rules: abandoned after deaths, zero, timeout. One attacker vs 2 respawning defenders is hard (see concerns). Shop from the curb of an own block (no polygon contained the point): ammo x3, vest, later more.
  - Win: Beto joined Los Pibes by invite and stood on another 717 anchor (plain teleport), Ana walked to her curb post and pressed T; both stayed on the sidewalk (headline `Edison ...` throughout), shot the defenders (Ana 2 kills, defenders respawning) -> `attackWon` at 88 s, HUD `4 manzanas`, headline `Edison entre Lima y Talcahuano — Los Pibes`. Screenshot: both avatars on the street next to the block.
  - Lose a defended block to a live attack: Beto left Los Pibes and created `Rivales` (3 starting blocks, far away); Caro joined Rivales. Setup shortcut: with the server stopped, the world file gave Rivales block 697 (a 717 neighbour) so the rival crew could reach Ana's block; server restarted, all three reloaded and logged back in from `mg.player`. Caro walked 15 m from her 697 spawn anchor to a 717 curb anchor, `Tomar (T)` showed, T; Beto walked from a 697 anchor to another 717 anchor. They held against Ana's 2 bot defenders (Caro died once, -10 s) -> `attackWon` at 88 s, 717 owner = Rivales. Ana, online elsewhere, got `¡Atacan Edison entre Lima y Talcahuano!` then `¡Perdiste Edison entre Lima y Talcahuano!`; her HUD went to 3 manzanas, scoreboard `1. Rivales 5 / 2. Los Pibes (vos) 3`.
  - Server logs: 0 errors, 0 buffer-overflow lines.
- Defenders now path along the streets (on-foot road graph) when the straight line to an intruder or anchor is blocked; before, a defender on the far side of a built-up block never reached the attacker.

### Fix round 2 (2026-11-04): solo balance

- Rule: a bot-gang block defends with 1 bot defender, respawning every 30 s (`GANG_DEFENDERS`, `GANG_DEFENDER_RESPAWN_S`). A player-crew block keeps 2 + active hires, respawning every 20 s. The server picks the values per owner through `TurfView.defenderCount` / `defenderRespawnS`. The attack stores `respawnS` at its start.
- Method: fresh world, same setup as above (production build, 2567 free before and after, temp world file).
  - `MG_DEV_TELEPORT=1` was used only for plain `teleport` to a curb anchor (no `exact`) and for `dev:advance` (3 h of income before each try).
  - One human ("Solo", crew Solitario, alone), scripted in the page. Before each try: one ammo box bought in the shop, no vest, health carried over. Then T on the curb and a hold that shoots the nearest defender and goes after it while health > 60.
- Solo, 5 fresh bot-gang blocks (all Los Rulos, defenders at start = 1 each), **4/5 won**:

  | try | result | time to win | notes |
  |---|---|---|---|
  | 1 | won | 78 s | |
  | 2 | won | 143 s | started at 25 hp |
  | 3 | abandoned | 20 s | started at 25 hp, died almost at once |
  | 4 | won | 86 s | |
  | 5 | won | 94 s | |

  Typical time to win is about 80-95 s. The single failure came from health carried over from the previous fight, not from the defenders. The respawn interval stays at 30 s (target was at least 3/5).
- 2 attackers vs a player-crew block (2 defenders, 20 s): Beto + Caro (crew Rivales) attacked Solitario's block 300.
  - Setup shortcut, as before: with the server stopped, the world file gave Rivales the neighbouring block 271. Turf clock advanced past Solitario's 24 h new-crew protection; the first T was refused `notAttackable`.
  - Both walked to curb anchors with an ammo box each. Both defenders (`def:300:1`, `def:300:2`) were killed.
  - Won in 88 s, contested: Beto dropped to 50 hp, Caro to 75 hp, and progress stalled near 37 while a defender stood.
  - Solo, online elsewhere, got `¡Atacan Monseñor Larumbe entre Sargento Cabral y San Lorenzo!` then `¡Perdiste …!`.
- Server logs: 0 errors.

## Visuals pack: map v2 balance (2026-11-04)

Map v2 (about 15.4k generated houses, `buildings` = `{pts, levels, kind}`) read by the sim; `loadGameMap` now throws on any version other than 2.

- bot-sim `7 600`: exploded 2, bot deliveries 14, kills 5 (bar: exploded <= 4, deliveries >= 3, kills >= 4). Pass.
- Solo takeover, **headless** (not the live browser run): `npm run solo-takeover -w shared -- [tries] [respawnS]` (`shared/scripts/solo-takeover.ts`) drives the shared sim: one human "Solo" alone in a crew, 48 rounds (start 24 + one ammo box), no vest, 100 hp, T on a curb anchor, one pistol click per 0.4 s at the nearest defender, walks toward it while health > 60. 5 fresh bot-gang blocks (evenly spaced ids), 1 defender, respawn 30 s, 5 roaming bots, fresh 100 hp each try (the live run carried health over, which caused its one failure).
  - Result at GANG_DEFENDER_RESPAWN_S = 30: **4/5 won** (67 s, 68 s, 94 s, 79 s; try 5 failed `abandoned` at 87 s). A 10-try run: 7/10.
  - Rule: 3 or 4 of 5 keeps 30 s. Kept; no retune.
- Perf on v2: turf-perf 900 s sim 3288 ms (budget 6000; 2351 ms before the houses), bots-perf 900 s 2435 ms, 1e5 zoneAt 130 ms (budget 200), blockAt 51 ms.
- Reachability: every POI node with a road node is in the main road component; 300 `chooseSpawn` points are not solid (test in `deliveries.test.ts`).

## Visuals pack: 2.5D frame rate (2026-11-04)

Path kept: **batched `Graphics`** (`client/src/render/buildings.ts`), one Graphics cleared and refilled per frame with the buildings whose footprint is in the view + 60 px, far-to-near, walls then roof, earcut roof triangles precomputed. The vertex-shader path was not built: the spike met the bar on the probe below.

Setup: production build (`npm run build -w client` + `vite preview --port 4173`), headless Chrome 156 via agent-browser, 1440 x 900, `?offline=1`. Headless used the GPU (`ANGLE Metal Renderer: Apple M3 Max`), not a software path, so the fps numbers roughly track a real Chrome on the owner's Mac (same machine family, but not the owner's Chrome and no other tabs). Drive: the probe holds ArrowUp (KeyboardEvent with keyCode 38) and moves `__city.car` along a straight-ish real road route from the station (1163 m, chunks 2,-2 / 3,-2 / 4,-2 / 4,-3) at `CAR_MAX_SPEED` 22 m/s for 60 s, there and back, so the camera sits at zoom 0.70 the whole time. First 30 frames dropped. Run 1 = fresh page load (chunks painted on the way), run 2 = same page again.

`__city.frames` (Phaser's loop delta, the documented probe):

| mode | run | avg fps | worst frame | frames > 20 ms | buildings drawn (avg / max) | `BuildingLayer.draw` CPU avg / p95 |
|---|---|---|---|---|---|---|
| 2.5D (first spike, `clear()` + push) | 1 | 59.7 | 28.3 ms | 30 | 310 / 409 | 0.45 / 0.8 ms |
| 2.5D (first spike) | 2 | 59.7 | 45.0 ms | 12 | 312 / 409 | 0.45 / 0.9 ms |
| 2.5D (commands written in place into the plain array) | 1 | 59.4 | 31.7 ms | 64 | 308 / 409 | 0.54 / 0.9 ms |
| 2.5D (in place, plain array) | 2 | 59.9 | 25.0 ms | 10 | 312 / 409 | 0.35 / 0.5 ms |
| 2.5D (final, command stream in a reused Float64Array) | 1 | 59.5 | 30.0 ms | 51 | 310 / 409 | 0.27 / 0.3 ms |
| 2.5D (final) | 2 | 59.9 | 23.4 ms | 19 | 312 / 409 | 0.17 / 0.3 ms |
| `?flat=1` (no walls/roofs, baseline) | 1 | 59.8 | 23.3 ms | 20 | - | - |
| `?flat=1` | 2 | 59.5 | 38.3 ms | 39 | - | - |

Bar (>= 55 fps avg, no frame > 50 ms) met on this probe in every run.

**Caveat: Phaser's delta is smoothed and hides hitches.** Measured with raw `requestAnimationFrame` timestamps in the same runs, both modes have occasional long frames:

| mode | run | raw avg fps | raw worst | raw frames > 50 ms |
|---|---|---|---|---|
| 2.5D first spike | 1 | 59.3 | 267 ms | 9 |
| 2.5D first spike | 2 | 59.5 | 233 ms | 4 |
| 2.5D final | 1 | 59.1 | 233 ms (plus a 1117 ms frame at load) | 9 |
| 2.5D final | 2 | 59.1 | 583 ms | 4 |
| `?flat=1` | 1 | 56.2 | 2867 ms (chunk painting) | 6 |
| `?flat=1` | 2 | 59.5 | 167 ms | 4 |

Causes, from heap sampling (`performance.memory` per frame): the 150-770 ms frames line up with major GCs (one 43-83 MB heap drop each, on a ~240-330 MB heap); the multi-second ones in flat run 1 are chunk RenderTexture painting on first visit (pre-existing). The 2.5D layer raises the allocation rate from ~1 MB/s (flat) to ~20 MB/s while driving (~8 MB/s standing still), so major GCs come more often (about 1-2 per minute vs ~1). Most of that is Phaser's own `GraphicsWebGLRenderer` processing ~2k triangles per frame: with `draw()` stubbed out but the Graphics still rendering it stays at 7.7 MB/s; hiding the Graphics drops it to 0.7 MB/s. Writing the command stream into a reused Float64Array instead of `clear()` + push removed our own share (draw CPU 0.45 -> 0.2-0.3 ms) but not the renderer's.

If the owner feels a hitch every half minute or so while driving, the fix is a custom WebGL renderable (Phaser `Extern`) that fills one preallocated vertex buffer per frame (lean on the CPU stays at ~0.3 ms) or the static-buffer vertex-shader path from the spec. Either one gets rid of the renderer's garbage.

Screenshots (scratchpad, not committed): station area at zoom 1.0 (`t3-station-2_5d.png`); same frame with an injected stand-in human behind the terracotta block at the top-left edge, that building drawn at 35 % (`t3-fade-demo.png`).

## Visuals pack: sign-off measurements (Task 7, 2026-11-04)

Production build served by the production server (`NODE_ENV=production tsx src/index.ts`, port 2567, free before and after), headless Chrome 156 via agent-browser at 1440 x 900 (GPU: ANGLE Metal, Apple M3 Max). Not the owner's Chrome. Machine load came from other sessions: 1-min load 3-6 during the runs below. Two spells of load 80-98 (another session's pytest plus system daemons) were waited out, and nothing was measured during them.

### Frame rate, `?offline=1` probe (spec Done 4)

Same drive as the 2.5D section above: 1163 m road route from the station across chunks 2,-2 / 3,-2 / 4,-2 / 4,-3 at 22 m/s for 60 s, there and back, zoom 0.70. Run 1 is a fresh page load; run 2 is the same page.

| build | run | avg fps (`__city.frames`) | worst | frames > 50 ms | raw rAF avg | raw worst | raw frames > 50 ms |
|---|---|---|---|---|---|---|---|
| b4c128d | 1 | 59.8 | 26.7 ms | 0 | 59.8 | 117 ms | 3 |
| b4c128d | 2 | 59.8 | 31.7 ms | 0 | 59.2 | 333 ms | 4 |
| final | 1 | 59.4 | 35.0 ms | 0 | 59.4 | 117 ms | 12 (8 in the first 10 frames) |
| final | 2 | 59.6 | 51.7 ms | 8 | 59.3 | 383 ms | 6 |

The offline probe does not run the curb strip, so the final build draws the same as b4c128d here. The difference between rows is run-to-run noise.

**Spike profile** (CDP trace with a 0.2 ms CPU profile and V8 GC events, two drives; the profiler inflates script time by roughly 3x):
- GC is not the offline cause. There were 31-39 minor GCs per minute at ~1-2 ms each (max 13 ms after startup). There was no major GC in the offline drives, except one 838 ms major GC that ran during chunk painting in a traced run.
- Startup (first ~2 s): chunk RenderTexture painting, Phaser init and the first minor GCs (up to 0.4-0.9 s). This predates the pack.
- Chunk crossings: `mapLayer` paints new ground chunks (earcut `fillPoints` into a 2000 px RenderTexture, up to 2.7 s on a first visit under the profiler) and destroys far ones (`deleteFramebuffer`, 35-105 ms). This predates the pack and was not chased.
- Once per page load, at the first entry into chunk 3,-2 (~9 s into the drive), one `BuildingLayer.draw` takes 70-230 ms. The trace shows `V8.DeoptimizeCode` in that frame, and the rest of the frame runs unoptimised (`silhouetteCovers`/`pointInQuad` self time). It does not recur on the second pass. It is the same at b4c128d (71 ms at the same spot), so it is a JIT event, not an allocator.
- `(program)` / idle gaps of 100-500 ms with no script: GPU/compositor waits or machine load.
- Allocation while driving offline: ~14-16 MB/s in total. A heap-sampling profile puts ~7 MB/s of that in Phaser's `GraphicsWebGLRenderer` replaying the building triangles, mostly a boxed double per vertex at its `batchFillTriangle` -> `batchTri` call, and 0.8 MB/s in `Array.prototype.sort` in `BuildingLayer.draw`. An integer command stream on a 1/8-scaled Graphics plus a native typed-array sort was tried. It cut the standing allocation from 9.0 to 7.8 MB/s and the driving allocation from ~16 to ~14 MB/s, and changed no spike counts, so it was reverted (patch kept out of the repo).

### Online (5 bots, firefight, burning car)

On the production server, the scene allocated far more than offline. A heap-sampling profile in a car at zoom 0.7 measured **107 MB/s**. The largest share was Phaser replaying the **curb strip** Graphics every frame. Phaser allocates a `Path` and a `Point` per vertex for every stroked path on every frame, and the curb strip draws thousands of segments on screen (Task 4's "redrawn only when ownership changes" held for our code, but not for Phaser's per-frame replay). Each online 60 s run had one **major GC of 0.7-0.8 s**.

**Fix (this task):** `CurbStrip` now bakes the settled strips into one RenderTexture per 500 m chunk, holding every block whose strip touches that chunk, clipped by the texture. A chunk's texture is painted when the chunk comes on screen and again only when a block in it changes. It is hidden off screen and released after 10 s off screen. Blocks under attack still pulse in one per-frame Graphics. The bookkeeping lives in `ChunkTextures` (curbMath.ts, unit-tested). Measured with a heap-sampling profile at the same spot, on foot: **67.7 -> 38.2 MB/s** (46.8 -> 35.2 MB/s at another spot). The strips look the same, but they are now sampled at 1 texel per world px, so at on-foot zoom 2 they are as soft as the ground texture. Each live chunk texture uses 16 MB of GPU memory.

Online raw rAF, 60 s, crash-driving a car until it burns (5 bots, defenders shooting nearby in some runs): before the fix, 51.4 fps / 46 frames > 50 ms / worst 733 ms, and 55.1 / 19 / 1367 ms in a traced run. After the fix, 52.9 / 40 / 533 ms, and 51.8 / 45 / 1133 ms traced. The spike counts did not move within this machine's noise. Causes in the traced run after the fix:
- one 0.70 s major GC;
- feedback-pack effects and audio on crash/burn events (`onEvents` -> `play`, `shake`, `drawDecals`, 60-300 ms under the profiler);
- idle/`requestAnimationFrame` gaps of ~0.5 s (machine).

What still allocates online (~35-38 MB/s on foot):
- BuildingLayer triangles through Phaser's Graphics renderer (~7-10 MB/s);
- HUD minimap / turf map `fillPoints` (earcut every frame) and strokes, which predate the pack;
- effects.

The remaining fix that would take the major GC out is a custom WebGL renderable (static vertex buffers) for the buildings, plus caching the HUD polygons. That is design work, left open.

### Saved world on map v2 (Step 2)

`server/data/world.json` (owner world, saved 18:06, before map v2 at 18:39) was copied with its `.bak` to a temp dir and served via `MG_WORLD_FILE`. Neither original was modified (SHA-256 checked before and after). The server started with no blocks-hash refusal (world `blocksHash` fb55dd76cc73 = `blocks.json`). Owners were identical after load and flush: 820 blocks = puente 270, grises 274, rulos 273, crew Paredon 3. The 1 player and 1 crew (bank 5) were kept.

### Browser checks deferred by earlier tasks

Done in two to three agent-browser sessions (Ana / Beto, later Caro / Dani), `?debug=1`, `MG_DEV_TELEPORT=1` (plain and `exact` teleport only), with keys dispatched as `KeyboardEvent` with keyCode. They read the new debug-only probe `window.__net.view` (`walker(id)`: sprite texture, tint, alpha, ring key; `buildings`: drawn/faded; `curb(blockId)`: owner, style, texture visibility, pulse alpha).

- **(a) Friend behind a tower at the screen edge: pass.** Ana stood at (920, -420). Beto stood 3 m behind an 11-level building at (989, -414), at screen x 1270 of 1440. `buildings.faded` = 1 in all 5 samples. Controls: Beto on screen at x 1392 but outside the silhouette gave faded = 0, and Beto far away gave 0. Screenshot `2026-11-04-visuals-tower-fade.png`.
- **(b) Dead pose: pass.** Ana (human), killed by a defender: `p_manBlue_stand`, tint 0x666666, alpha 0.7, ring key `x…` (pool, no ring). Defender `def:535:1` (bot), killed: `p_manOld_stand`, 0x666666, 0.7.
- **(c) Other gang bodies: pass.** Rulos defender `def:535:1` = `p_manOld_gun` with ring 0xa6785b. Puente defenders `def:525:1` and `def:497:1` = `p_survivor_gun` with ring 0x5b7fa6. Hitman / Los Grises was seen in Task 5.
- **(d) Curb strip: pass.**
  - Owned, settled: alpha 0.7 in the owner colour.
  - Under attack (block 535): 25 samples 80 ms apart read 98 77 59 47 40 44 54 69 84 95 81 65 51 42 40 45 57 72 87 97 100 95 83 68 55 (40-100 %, about 1 Hz).
  - Dormant crew: Dani created `Solos` (3 blocks) and left it (0 members, so dormant). In Caro's view, blocks 223/244 drew colour 0x43a047 at alpha 0.3. The texture was painted when Caro arrived.
- **(e) Takeover while the chunk is off screen: pass.** Beto stood at (1303, -576), where block 525's texture was not visible. Ana took 525 from La Banda del Puente. Before Beto arrived, his client already held the owner Pibes (0xfb8c00, 0.7) with no texture shown. After his teleport, the texture showed with Pibes orange (first visible 2.4 s after the teleport was sent, which includes the teleport round trip). Screenshot check: orange strip around 525, blue on neighbour 497.
- Sign-off screenshots: `docs/research/2026-11-04-visuals-station-driving.png`, `…-on-foot-turf.png` (Caro on the curb of owned 525 attacking 497: orange strips, the attacked block's strip mid-pulse, the Survivor defender with its blue ring), `…-tower-fade.png`.

### Suite

- `npm test` x2: shared 195, tools 39, client 181, server 120, all pass both times.
- `npm run typecheck` clean.
- bot-sim `7 600`: exploded 2, bot deliveries 14, kills 5 (bar: exploded <= 4, deliveries >= 3, kills >= 4).
