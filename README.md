# TrailKind

TrailKind is a small Expo app for planning and following accessible walks on a locally saved street network. The areas, field conditions and coordinates are synthetic. The app replays local metre-based fixes through the same projection and routing logic used by the location controls. It does not request device GPS permissions.

## Run

Use Node 22.14 or later.

```sh
npm install
npm run typecheck
npm test
npm run build
npm start
```

Scan the Expo QR code on a device with a matching SDK 54 client or start an emulator. `npm run web` runs the same screen in a browser. `npm run build` exports the web bundle to `dist`. Dependency installation uses the npm registry. After installation, the route tests need no service or network.

## Try a walk

1. Download Riverside from the sample catalogue. Select the Tram stop and Library with the Manual wheelchair profile. The initial route should show Platform walk, East ramp and Library walk, for 109 m. Switch to Gentler slopes to see a route via Meadow bend and a signal crossing.
2. Select Work offline, return to Manual wheelchair, and start the walk. Pick Midpoint · East ramp in Location samples. Guidance should show the remaining half of East ramp toward Upper landing and then Library walk.
3. In Field closures, choose East ramp, enter a reason, select 15 min, and record it. The route stops at the current position and shows the closure reason. The map and route list give no reverse guidance. Use the Upper landing fix to verify a new legal start. Alternatively, stay at the midpoint and advance the clock 15 minutes so the closure expires and forward guidance resumes.
4. Return to the Tram stop fix with the closure still active to use the meadow detour. Withdraw the closure to restore the ramp route. End the walk, download Pine Grove after re-enabling the catalogue, and reopen both saved areas offline.

The source is embedded for repeatable download and connection-loss demonstrations. Work offline gates that source. Downloaded maps and field records are stored in AsyncStorage. The active walk and controlled clock reset when the app restarts, and stored closure windows continue to refer to the same synthetic clock timeline. The default clock is June 16, 2025 at 10:00 UTC.

## Routing contracts

- Grades are signed in the mapped forward direction and negate on permitted reverse arcs. Surface, signal, physical breaks and closures are hard restrictions. The shortest legal distance wins.
- Field closures have half-open windows, begin inclusive and end exclusive. The baseline evaluates the whole route at the current clock reading and recomputes on location, profile and observation changes.
- A fix can locate a junction, a fraction inside a segment, or an unconfirmed position. Interior starts can only use legally traversable remaining portions, including direction restrictions. Full closures at the current segment suspend directions until there is a valid position or the closure ends.
- Saved areas are self-contained. Observations are attached to a particular area revision and segment ID. Field records survive region removal.

## Field report drafts

- Starting a report snapshots the confirmed position where the obstacle was seen as the draft anchor. A report cannot be started from an unconfirmed (`lost`) fix. At a junction the segment is chosen explicitly, because a place does not identify one segment.
- The anchor is immutable. Location samples, rerouting and clock changes after the report is opened never rewrite the draft. Drafts are stored separately from active guidance and survive an app restart.
- The segment marker only changes through an explicit marker choice (`reanchor`), and only when the current fix is confirmed. An unconfirmed fix is rejected and leaves the existing marker untouched; it can never become a marker or an anchor.
- A failed save preserves the draft and its original anchor. Each record takes a stable id derived from the draft id, so retrying after a write failure is idempotent: a successful retry produces exactly one field record, and the draft is discarded only after that record is persisted.

