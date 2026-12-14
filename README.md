# Martínez Streets

Top-down multiplayer browser game on the real street map of Martínez, Buenos Aires (from OpenStreetMap).
Up to 4 players share one room: make deliveries to earn money, and get in each other's way (steal the
package, steal the car, or shoot). A round lasts 15 minutes; whoever ends with the most money wins.
Bots fill empty seats.

The in-game text is currently in Spanish (Rioplatense).

## Controls

| Key | Action |
|---|---|
| WASD / arrows | Walk / drive |
| Mouse | Aim |
| Left click | Shoot (fists or pistol) |
| E / Enter | Get in / out of a car |
| Space | Start the round (from the lobby) |

## Run

```bash
npm i
npm test            # all workspaces (shared, tools, client, server)
npm run typecheck
npm run dev -w server
npm run dev -w client
```

`npm run playtest` builds the client, starts the server on port 2567 and opens a `cloudflared` quick
tunnel so friends can join over the internet (needs `cloudflared` installed). Ctrl-C stops everything.

## Development

- Regenerate the map from OSM: `npm run map -w tools`.
- Server dev-only flags: `MG_DEV_TELEPORT=1`, `MG_DEV_LAG_MS`.
- URL flags: `?debug=1` exposes `window.__net` (and `__net.view`: how each person is drawn, dimmed
  buildings, kerb strip per block); `?name=X` skips the name prompt; `?flat=1` draws the map flat (no
  2.5D buildings); `?offline=1` runs alone, without a server, with the `window.__city` probe (fps per frame).
- Immersive 3D mode: `?threed=1` (combines with `offline`/`debug`). Draws the city with MapLibre GL:
  buildings extruded from OSM levels, tree canopies in squares, streets, and billboards for cars and
  people. `R` rotates the camera, `[` and `]` tilt it, `V` follows your heading. The simulation stays 2D;
  this is another renderer of the same world.
- Playtest and performance notes: `docs/playtest-notes.md`.

## Licenses and attribution

- Code: MIT, see `LICENSE`.
- Map data (`shared/data/`, `tools/osm/cache/`): © OpenStreetMap contributors, available under the Open
  Database License (ODbL), https://www.openstreetmap.org/copyright. The attribution is always shown on
  screen. Any derived map must keep that attribution and be shared under the same license. Contact
  fields (phone, email) were removed from the cached OSM data.
- Character sprites: Kenney (kenney.nl), CC0, Top-down Shooter pack; see `client/public/sprites/LICENSES.md`.
- Sound effects: Kenney (kenney.nl), CC0; see `client/public/audio/LICENSES.md`. Other sounds are
  synthesized in the browser.
